//! One interactive picker, one exact coordinate, fixed filenames. No recursive
//! search, manifest parsing, archive extraction or disclosure of repository paths.
use super::*;

fn component(s: &str) -> bool {
    if !s
        .as_bytes()
        .first()
        .is_some_and(|ch| ch.is_ascii_alphanumeric() || *ch == b'_')
        || s.contains("..")
        || s.ends_with('.')
        || !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
    {
        return false;
    }
    let base = s.split('.').next().unwrap_or_default().to_ascii_uppercase();
    !matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !(base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && base.as_bytes()[3].is_ascii_digit())
}
struct Artifact {
    title: &'static str,
    relative: PathBuf,
    names: Vec<(&'static str, String)>,
}
fn resolve(tool: &str, name: &str) -> Option<Artifact> {
    if name.len() > 192 {
        return None;
    }
    match tool {
        "maven" => {
            let parts = name.split(':').collect::<Vec<_>>();
            let [group, id, version] = parts.as_slice() else {
                return None;
            };
            if !parts.iter().all(|s| component(s)) || !group.split('.').all(component) {
                return None;
            }
            let mut relative = group.split('.').collect::<PathBuf>();
            relative.push(id);
            relative.push(version);
            let prefix = format!("{id}-{version}");
            Some(Artifact {
                title: "选择本地 Maven 仓库根目录",
                relative,
                names: vec![
                    ("jar", format!("{prefix}.jar")),
                    ("pom", format!("{prefix}.pom")),
                    ("sources", format!("{prefix}-sources.jar")),
                ],
            })
        }
        "node" => {
            let relative = if let Some(scoped) = name.strip_prefix('@') {
                let (scope, id) = scoped.split_once('/')?;
                if !component(scope) || !component(id) {
                    return None;
                }
                PathBuf::from(format!("@{scope}")).join(id)
            } else {
                if !component(name) {
                    return None;
                }
                PathBuf::from(name)
            };
            Some(Artifact {
                title: "选择项目的 node_modules 目录",
                relative,
                names: vec![("package.json", "package.json".to_owned())],
            })
        }
        "cargo" => {
            let (id, version) = name.split_once('@')?;
            if !component(id)
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                || !component(version)
            {
                return None;
            }
            let core = version.split(['-', '+']).next()?;
            if core.split('.').count() != 3
                || !core
                    .split('.')
                    .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                || version.len() == core.len() + 1
            {
                return None;
            }
            Some(Artifact {
                title: "选择存放 .crate 文件的 Cargo 缓存目录",
                relative: PathBuf::new(),
                names: vec![("crate", format!("{id}-{version}.crate"))],
            })
        }
        _ => None,
    }
}

fn lookup(root: &Path, artifact: Artifact) -> Result<Value> {
    if !folder(root) {
        return Err(STALE.into());
    }
    let mut dir = root.to_owned();
    let mut found = Vec::new();
    let mut incomplete = false;
    for part in artifact.relative.components() {
        if !matches!(part, Component::Normal(_)) {
            return Err(STALE.into());
        }
        dir.push(part);
        match dir.symlink_metadata() {
            Ok(m) if plain(&m) && m.is_dir() => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(json!({"found":[],"incomplete":false}));
            }
            _ => return Ok(json!({"found":[],"incomplete":true})),
        }
    }
    for (id, file) in artifact.names {
        match dir.join(file).symlink_metadata() {
            Ok(m) if plain(&m) && m.is_file() && m.len() > 0 => found.push(id),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => incomplete = true,
        }
    }
    Ok(json!({"found":found,"incomplete":incomplete}))
}
pub(super) fn inspect(
    app: &tauri::AppHandle,
    tool: &str,
    dependency: &str,
    check: impl Fn() -> Result<Arc<Scope>>,
) -> Result<Value> {
    let artifact = resolve(tool, dependency).ok_or(STALE)?;
    let picked = app
        .dialog()
        .file()
        .set_title(artifact.title)
        .blocking_pick_folder();
    let _scope = check()?;
    let Some(picked) = picked else {
        return Ok(Value::Null);
    };
    let value = lookup(&picked.into_path().map_err(|_| STALE)?, artifact)?;
    check()?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coordinate_is_not_a_path_or_command() {
        for (tool, name) in [
            ("maven", "dev.team:../other:1"),
            ("maven", "dev..team:lib:1"),
            ("node", "../outside"),
            ("node", "@scope/name/other"),
            ("node", "aux.txt"),
            ("node", "C:/secret"),
            ("node", "pkg#build"),
            ("cargo", "serde@*"),
            ("cargo", "serde@1;run"),
            ("cargo", "serde@https://example.test"),
            ("shell", "node"),
        ] {
            assert!(resolve(tool, name).is_none())
        }
    }
    #[test]
    fn exact_metadata_only() {
        let f = tempfile::tempdir().unwrap();
        let root = PathBuf::from(display_path(&f.path().canonicalize().unwrap()));
        for (tool, name, path, id) in [
            (
                "maven",
                "dev.team:lib:1.0",
                "dev/team/lib/1.0/lib-1.0.jar",
                "jar",
            ),
            ("node", "@org/pkg", "@org/pkg/package.json", "package.json"),
            ("cargo", "serde@1.2.3", "serde-1.2.3.crate", "crate"),
        ] {
            let p = root.join(path);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, "unparsed").unwrap();
            let result = lookup(&root, resolve(tool, name).unwrap()).unwrap();
            assert_eq!(result, json!({"found":[id],"incomplete":false}));
            fs::write(&p, "").unwrap();
            assert_eq!(
                lookup(&root, resolve(tool, name).unwrap()).unwrap()["incomplete"],
                true
            );
        }
    }
}
