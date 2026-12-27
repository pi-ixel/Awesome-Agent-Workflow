//! Read-only metadata for local tools. No command line, URL, caller-supplied
//! directory, file contents, version subprocess or dependency cache access.
use super::*;
mod dependency;
// Exercise the grant contract without exposing an IPC entry until the
// workspace can supply an authoritative dependency graph and session.
#[cfg(test)]
mod sources;

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum Inspection {
    Probe {},
    InspectTool { tool: String },
    ReadDependency { tool: String, dependency: String },
}
use std::{fs, path::Component};
use tauri_plugin_dialog::DialogExt;

const MANIFESTS: &[&str] = &[
    "pom.xml",
    "mvnw",
    "mvnw.cmd",
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "tsconfig.json",
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "rust-toolchain",
];
const TOOLS: &[(&str, &[&str])] = &[
    ("jdk", &["javac", "java"]),
    ("maven", &["mvn"]),
    ("node", &["node"]),
    ("cargo", &["cargo"]),
    ("rustfmt", &["rustfmt"]),
    ("prettier", &["prettier"]),
];
fn binary(name: &str) -> String {
    if !cfg!(windows) {
        return name.into();
    }
    format!(
        "{name}.{}",
        if matches!(name, "mvn" | "prettier") {
            "cmd"
        } else {
            "exe"
        }
    )
}
fn plain(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}
#[cfg(windows)]
fn device_name(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    stem.strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(suffix, "\u{b9}" | "\u{b2}" | "\u{b3}")
                || (suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_digit())
        })
}

fn local(path: &Path) -> bool {
    let Some(raw) = path.to_str() else { return false };
    if raw.starts_with("//") || raw.contains('\0') { return false }
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    #[cfg(windows)]
    {
        use std::{os::windows::ffi::OsStrExt, path::Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
        {
            return false;
        }
        for part in path.components() {
            if let Component::Normal(name) = part {
                let name = name.to_string_lossy();
                if name.contains(':') || name.ends_with(['.', ' ']) || device_name(&name) {
                    return false;
                }
            }
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetDriveTypeW(path: *const u16) -> u32;
        }
        let Some(root) = path.ancestors().last() else {
            return false;
        };
        let wide: Vec<_> = root.as_os_str().encode_wide().chain([0]).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } != 3 {
            return false;
        }
    }
    true
}
// Validate parents before inspecting a child; do not follow junctions in PATH.
fn folder(path: &Path) -> bool {
    matches!(probe_folder(path), Ok(true))
}

// Absence is a complete result for the optional project-local node_modules/.bin.
// Invalid paths, unreadable parents and junctions are never evidence of absence.
fn probe_folder(path: &Path) -> Result<bool> {
    if !local(path) {
        return Err(STALE.into());
    }
    let mut prefix = PathBuf::new();
    for component in path.components() {
        prefix.push(component);
        if matches!(component, Component::Normal(_)) {
            match prefix.symlink_metadata() {
                Ok(m) if plain(&m) && m.is_dir() => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
                _ => return Err(STALE.into()),
            }
        }
    }
    Ok(true)
}

fn search_folder(path: &Path, source: &str, partial: &mut bool) -> bool {
    match probe_folder(path) {
        Ok(true) => return true,
        Ok(false) if source == "project" => {}
        _ => *partial = true,
    }
    false
}

fn entry(path: &Path, name: &str, directory: bool) -> Value {
    json!({"path":display_path(path),"name":name,"directory":directory,"symlink":false})
}
fn candidate(meta: &fs::Metadata) -> bool {
    plain(meta) && meta.is_file() && meta.len() > 0
}

fn metadata(
    dir: &Path,
    names: impl IntoIterator<Item = String>,
    installation: bool,
) -> Result<Value> {
    if !folder(dir) {
        return Err(STALE.into());
    }
    let mut entries = Vec::new();
    let mut partial = false;
    for name in names {
        let file = dir.join(&name);
        match file.symlink_metadata() {
            Ok(m)
                if plain(&m)
                    && (if name == "bin" {
                        m.is_dir()
                    } else if installation {
                        candidate(&m)
                    } else {
                        m.is_file()
                    }) =>
            {
                entries.push(entry(&file, &name, m.is_dir()))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => partial = true,
        }
    }
    Ok(json!({"folder":entry(dir,"",true),"entries":entries,"truncated":partial}))
}
fn detect(root: &Path, current: impl Fn() -> bool) -> Result<(Value, bool)> {
    let mut detected = json!({});
    let mut partial = false;
    let mut visit = |dir: &Path, source: &str, only: &[&str]| -> Result<()> {
        if !current() {
            return Err(STALE.into());
        }
        if !search_folder(dir, source, &mut partial) {
            return Ok(());
        }
        for &(tool, names) in TOOLS {
            if !detected[tool].is_null() || (!only.is_empty() && !only.contains(&tool)) {
                continue;
            }
            if names.iter().all(|n| {
                match dir.join(binary(n)).symlink_metadata() {
                    Ok(m) if candidate(&m) => true,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
                    _ => {
                        partial = true;
                        false
                    }
                }
            }) {
                detected[tool] = json!(source);
            }
        }
        Ok(())
    };
    visit(&root.join("node_modules/.bin"), "project", &["prettier"])?;
    for (name, tools) in [
        ("JAVA_HOME", &["jdk"][..]),
        ("MAVEN_HOME", &["maven"][..]),
        ("M2_HOME", &["maven"][..]),
        ("CARGO_HOME", &["cargo", "rustfmt"][..]),
    ] {
        if let Some(home) = std::env::var_os(name) {
            visit(&PathBuf::from(home).join("bin"), name, tools)?;
        }
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut paths = std::env::split_paths(&path);
    for dir in paths.by_ref().take(128) {
        visit(&dir, "PATH", &[])?;
    }
    Ok((detected, partial || paths.next().is_some()))
}
// A native picker may outlive workspace shutdown. Keep only a weak reference
// while the user decides, and never substitute a newer workspace on return.
fn suspended<T>(scope: Arc<T>, current: impl Fn(&Arc<T>) -> bool) -> impl Fn() -> Result<Arc<T>> {
    let weak = Arc::downgrade(&scope);
    move || weak.upgrade().filter(&current).ok_or_else(|| STALE.into())
}

pub(super) fn inspect(app: tauri::AppHandle, scope: Arc<Scope>, input: Value) -> Result<Value> {
    let epoch = scope.epoch.load(Ordering::Acquire);
    let resume = suspended(scope, move |scope| {
        !scope.revoked.load(Ordering::Acquire)
            && scope.epoch.load(Ordering::Acquire) == epoch
            && active().is_some_and(|s| Arc::ptr_eq(&s, scope))
    });
    let check = || -> Result<Arc<Scope>> {
        let scope = resume()?;
        scope.verify()?;
        Ok(scope)
    };
    check()?;
    let request: Inspection =
        serde_json::from_value(input["request"].clone()).map_err(|_| STALE)?;
    // Never queue a native picker behind a superseded request.
    static PICKER: Mutex<()> = Mutex::new(());
    let _picker = if matches!(&request, Inspection::Probe {}) {
        None
    } else {
        Some(PICKER.try_lock().map_err(|_| STALE)?)
    };
    let result = match request {
        Inspection::ReadDependency { tool, dependency } => {
            return dependency::inspect(&app, &tool, &dependency, check);
        }
        Inspection::Probe {} => {
            let scope = check()?;
            let root = PathBuf::from(display_path(&scope.root));
            let mut metadata = metadata(&root, MANIFESTS.iter().map(|n| n.to_string()), false)?;
            let (detected, partial) = detect(&root, || resume().is_ok())?;
            metadata["detected"] = detected;
            if partial {
                metadata["truncated"] = json!(true)
            }
            vec![metadata]
        }
        Inspection::InspectTool { tool } => {
            let tool = tool.as_str();
            let (_, names) = TOOLS.iter().find(|(key, _)| *key == tool).ok_or(STALE)?;
            let picked = app
                .dialog()
                .file()
                .set_title("选择本机工具安装目录或 bin 目录")
                .blocking_pick_folder();
            let _scope = check()?;
            let Some(picked) = picked else {
                return Ok(json!([]));
            };
            let path = picked.into_path().map_err(|_| STALE)?;
            let names = || names.iter().map(|n| binary(n));
            let root = metadata(&path, names().chain(std::iter::once("bin".to_owned())), true)?;
            let mut folders = vec![root];
            let bin = path.join("bin");
            if folder(&bin) {
                folders.push(metadata(&bin, names(), true)?)
            }
            folders
        }
    };
    check()?;
    Ok(json!(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suspended_picker_rejects_epoch_change_and_does_not_pin_workspace() {
        let active = Arc::new(AtomicU64::new(7));
        let resume = suspended(active.clone(), |s| s.load(Ordering::Acquire) == 7);
        assert_eq!(Arc::strong_count(&active), 1);
        assert!(Arc::ptr_eq(&active, &resume().unwrap()));
        active.store(8, Ordering::Release);
        assert!(resume().is_err());
        let dropped = Arc::downgrade(&active);
        drop(active);
        assert!(dropped.upgrade().is_none());
        assert!(resume().is_err());
    }

    #[test]
    fn skipped_search_directories_are_not_complete_negative_results() {
        let fixture = tempfile::tempdir().unwrap();
        let root = PathBuf::from(display_path(&fixture.path().canonicalize().unwrap()));
        let missing = root.join("node_modules/.bin");
        let mut partial = false;
        assert!(!search_folder(&missing, "project", &mut partial));
        assert!(!partial);
        assert!(!search_folder(&missing, "PATH", &mut partial));
        assert!(partial);
        partial = false;
        fs::write(root.join("node_modules"), "not a directory").unwrap();
        assert!(!search_folder(&missing, "project", &mut partial));
        assert!(partial);
        partial = false;
        assert!(!search_folder(Path::new("relative"), "PATH", &mut partial));
        assert!(partial);
    }

    #[test]
    fn metadata_only_reports_fixed_names_and_skips_wrong_types() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::write(root.join("pom.xml"), "<project/>").unwrap();
        fs::write(root.join(".npmrc"), "private-setting").unwrap();
        fs::create_dir(root.join("Cargo.toml")).unwrap();
        let data = metadata(root, MANIFESTS.iter().map(|v| v.to_string()), false).unwrap();
        assert_eq!(data["entries"].as_array().unwrap().len(), 1);
        assert_eq!(data["entries"][0]["name"], "pom.xml");
        assert_eq!(data["truncated"], true);
        assert!(!data.to_string().contains("private-setting"));
    }

    #[test]
    fn empty_placeholder_is_not_a_tool_candidate() {
        let fixture = tempfile::tempdir().unwrap();
        let root = PathBuf::from(display_path(&fixture.path().canonicalize().unwrap()));
        let name = binary("node");
        fs::write(root.join(&name), "").unwrap();
        let data = metadata(&root, [name], true).unwrap();
        assert_eq!(data["entries"], json!([]));
        assert_eq!(data["truncated"], true);
    }

    #[test]
    fn only_known_read_actions_are_accepted() {
        for request in [
            json!({"action":"execute","tool":"node"}),
            json!({"action":"download"}),
            json!({"action":"probe","allowed":true}),
            json!({"action":"inspect-tool","tool":"node","path":"other"}),
        ] {
            assert!(serde_json::from_value::<Inspection>(request).is_err())
        }
    }

    #[test]
    fn reject_relative_or_parent_components_before_access() {
        assert!(!local(Path::new("../bin")));
        assert!(!local(Path::new("//server/share")));
        assert!(!local(&std::env::temp_dir().join("tools/../outside")));
        #[cfg(windows)]
        {
            assert!(!local(Path::new(r"\\server\share\jdk")));
            assert!(!local(Path::new(r"C:\tools:alias")));
            assert!(!local(Path::new(r"C:\tools\NUL.txt")));
            assert!(!local(Path::new(r"C:\tools\COM1")));
        }
    }
}
