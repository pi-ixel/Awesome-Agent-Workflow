use super::*;

fn image(path: PathBuf) -> PathBuf {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, b"\x7fELF").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    path.canonicalize().unwrap()
}

fn install(root: &Path, version: &str) -> PathBuf {
    let program = image(root.join("versions").join(version).join("bin").join(CLI));
    let current = serde_json::json!({"version": version, "path": format!("versions/{version}")});
    fs::write(root.join("current.json"), current.to_string()).unwrap();
    program
}

#[test]
fn updates_follow_current_while_explicit_program_stays_pinned() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("测试 CodeAgent");
    let first = install(&dir, "1.2616.01");
    assert_eq!(resolve_entry(&dir).unwrap(), first);
    let second = install(&dir, "1.2617.00");
    assert_eq!(resolve_entry(&dir).unwrap(), second);
    let (exe, config) = resolve(first.to_str().unwrap(), home.path().to_str()).unwrap();
    assert_eq!(exe, first);
    assert_eq!(config, home.path().canonicalize().unwrap());
}

#[cfg(windows)]
#[test]
fn wrapper_names_locate_native_image_without_using_the_script() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let actual = install(root, "1.2616.01");
    for name in ["codeagent.bat", "codeagent.cmd", "codeagent"] {
        let entry = root.join(name);
        fs::write(&entry, b"exit 99").unwrap();
        assert_eq!(resolve_entry(&entry).unwrap(), actual);
        assert_eq!(
            resolve_binary("codeagent", root.as_os_str()).unwrap(),
            actual
        );
        fs::remove_file(entry).unwrap();
    }
    for path in [
        r"\\host\share\codeagent.exe",
        r"\\.\pipe\codeagent.exe",
        r"C:\a:codeagent.exe",
    ] {
        assert!(!is_local(Path::new(path)));
    }
}

#[test]
fn invalid_or_stale_current_never_falls_back_to_another_binary() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let fallback = image(root.join("bin").join(CLI));
    assert_eq!(resolve_entry(root).unwrap(), fallback);
    for contents in [
        r#"{"version":"1","path":"../versions/1"}"#,
        r#"{"version":"1","path":"C:\\versions\\1"}"#,
        r#"{"version":"1","path":"versions/2"}"#,
        r#"{"version":"..","path":"versions/.."}"#,
        r#"{"version":"1","path":"versions/1"}"#,
        "broken",
        &" ".repeat(16385),
    ] {
        fs::write(root.join("current.json"), contents).unwrap();
        assert!(resolve_entry(root).is_err());
    }
}

#[test]
fn only_known_programs_and_absolute_search_directories_are_eligible() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let cli = image(root.join(CLI));
    let path = env::join_paths([Path::new(""), Path::new("."), Path::new("bin"), root]).unwrap();
    assert_eq!(resolve_binary("codeagent", &path).unwrap(), cli);
    assert!(search_path(&path, ENTRIES, &root.canonicalize().unwrap()).is_err());
    let other = image(root.join("other.exe"));
    assert!(resolve_entry(&other).is_err());
    for input in [
        "other.exe",
        "",
        "../codeagent",
        "./codeagent",
        "codeagent --help",
        "cmd",
    ] {
        assert!(resolve_binary(input, &path).is_err());
    }
}

#[cfg(unix)]
#[test]
fn scripts_and_links_outside_the_installation_are_rejected() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("installation");
    fs::create_dir(&root).unwrap();
    let script = root.join(PROGRAM);
    fs::write(&script, "#!/bin/sh\nexit 0").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(resolve_entry(&script).is_err());
    let other = image(dir.path().join(CLI));
    symlink(other, root.join(CLI)).unwrap();
    assert!(resolve_entry(&root).is_err());
}

#[test]
fn config_prefers_explicit_then_vendor_then_private_default() {
    let home = tempfile::tempdir().unwrap();
    let explicit = tempfile::tempdir().unwrap();
    let vendor = tempfile::tempdir().unwrap();
    let env_dir = Some(vendor.path().as_os_str());
    assert_eq!(
        resolve_config(explicit.path().to_str(), env_dir, None).unwrap(),
        explicit.path().canonicalize().unwrap()
    );
    assert_eq!(
        resolve_config(None, env_dir, None).unwrap(),
        vendor.path().canonicalize().unwrap()
    );
    let path = || Some(home.path().to_path_buf());
    let default = home.path().join(".cac");
    assert!(resolve_config(Some("relative"), env_dir, path()).is_err());
    assert!(resolve_config(None, Some(OsStr::new("relative")), path()).is_err());
    assert!(resolve_config(default.to_str(), None, path()).is_err());
    assert!(!default.exists());
    let config = resolve_config(None, None, path()).unwrap();
    assert_eq!(config, default.canonicalize().unwrap());
    assert_eq!(resolve_config(None, None, path()).unwrap(), config);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(config.metadata().unwrap().permissions().mode() & 0o077, 0);
    }
}
