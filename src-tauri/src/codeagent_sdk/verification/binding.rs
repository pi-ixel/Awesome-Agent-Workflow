use super::*;
use std::{fs, path::Path};
use tempfile::TempDir;

// 模拟 CLI 工作区接口的持久化记录。
fn state_sample(root: &TempDir, project: &Path, roots: &Value, id: &str) -> PathBuf {
    let file = root.path().join(".cac/state/codeagent-server.jsonl");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(
        &file,
        format!(
            "{}\n",
            json!({"id":id,"cwd":project,"directory":project,"additional_roots":roots})
        ),
    )
    .unwrap();
    file
}

#[test]
fn large_session_preserves_body_and_rollback_without_a_file_size_limit() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("A");
    let identity = root.path().join("identity.json");
    let target = Target {
        root: root.path(),
        project: &cwd,
        sid: "original",
        identity: &identity,
    };
    let (path, _) = target.files().unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let header = format!(
        "{}\n",
        json!({"type":"system","subtype":"init","sessionId":"original","cwd":cwd,"workspaceID":"default"})
    );
    let row = format!("{}\n", json!({"type":"user","text":"字".repeat(32768)}));
    let mut file = fs::File::create(&path).unwrap();
    file.write_all(header.as_bytes()).unwrap();
    for _ in 0..700 {
        file.write_all(row.as_bytes()).unwrap();
    }
    drop(file);
    let after = json!({"workspace":"ws_42","roots":[root.path().join("B")]});
    state_sample(&root, &cwd, &after["roots"], "ws_42");
    let verify = |prefix: &str| {
        let mut input = io::BufReader::new(fs::File::open(&path).unwrap());
        assert_eq!(
            crate::codeagent_history::line(&mut input).unwrap(),
            prefix.as_bytes()
        );
        for _ in 0..700 {
            assert_eq!(
                crate::codeagent_history::line(&mut input).unwrap(),
                row.as_bytes()
            );
        }
        assert_eq!(input.read(&mut [0]).unwrap(), 0);
    };
    target.stage("ws_42", None, &after).unwrap();
    verify(&header.replacen("default", "ws_42", 1));
    target.recover().unwrap();
    verify(&header);
}

#[test]
fn empty_workspace_fallback_appends_only_and_rolls_back_unverified_changes() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("开发项目");
    let cwd = project.to_str().unwrap();
    let roots = vec![root.path().join("参考").to_str().unwrap().to_owned()];
    let config = root.path().join(".cac");
    let file = state_sample(&root, &project, &json!([]), "ws_17");
    let original = format!(
        "\u{feff}{}{}\r\n",
        fs::read_to_string(&file).unwrap(),
        json!({"id":"ws_90","cwd":root.path(),"additional_roots":[],"env":{"key":"keep"}})
    );
    fs::write(&file, &original).unwrap();
    let begin = || WorkspaceUpdate::prepare(&config, cwd, &roots, "ws_17", false);
    {
        let update = begin().unwrap();
        assert_eq!(update.id, "ws_91");
        let data = fs::read_to_string(&file).unwrap();
        let row: Value = serde_json::from_str(data.strip_prefix(&original).unwrap()).unwrap();
        assert_eq!(row["additional_roots"], json!(roots));
        assert_eq!(row["permission_policy"], json!({"mode":"default"}));
        assert_eq!(row["env"], json!({}));
        assert!(begin().is_err(), "不重复追加");
    }
    assert_eq!(fs::read_to_string(&file).unwrap(), original);
    let mut update = begin().unwrap();
    update.commit().unwrap();
    drop(update);
    assert!(fs::read_to_string(&file).unwrap().starts_with(&original));
    assert!(begin().is_err());
    for row in [
        json!({"id":"ws_17","cwd":project,"additional_roots":[root.path()]}),
        json!({"id":"ws_17","cwd":root.path(),"additional_roots":[]}),
        json!({"id":"ws_17","cwd":project}),
        json!({"id":"ws_17","cwd":project,"directory":root.path(),"additional_roots":[]}),
    ] {
        let text = format!("{row}\n");
        fs::write(&file, &text).unwrap();
        assert!(begin().is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
    }
    fs::write(&file, &original).unwrap();
    let mut update = begin().unwrap();
    fs::write(&file, b"external change").unwrap();
    assert!(update.commit().is_err());
    drop(update);
    assert_eq!(fs::read(&file).unwrap(), b"external change");
}

#[test]
fn isolated_header_is_the_only_change_until_verified() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("A");
    let b = root.path().join("B");
    for path in [&cwd, &b] {
        fs::create_dir(path).unwrap();
    }
    let dir = root
        .path()
        .join(".cac/projects")
        .join(crate::codeagent_history::project_slug(
            cwd.to_str().unwrap(),
        ));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("original.jsonl");
    let identity = root.path().join("identity.json");
    let bytes = format!(
        "\u{feff}{{\"type\":\"system\",\"subtype\":\"init\",\"sessionId\":\"original\",\"cwd\":{},\"workspaceID\" : \"default\",\"extra\":\"中文\"}}\r\n{{\"type\":\"user\",\"workspaceID\":\"default\"}}\r\n",
        json!(cwd)
    );
    fs::write(&path, &bytes).unwrap();
    fs::write(&identity, b"{\"workspace\":null}").unwrap();
    let before = fs::read(&identity).unwrap();
    let after = json!({"workspace":"ws_42","roots":[b],"parent":"parent"});
    let target = Target {
        root: root.path(),
        project: &cwd,
        sid: "original",
        identity: &identity,
    };
    for (id, roots) in [("ws_99", json!([b])), ("ws_42", json!([]))] {
        state_sample(&root, &cwd, &roots, id);
        assert!(
            target.stage("ws_42", Some(&before), &after).is_err(),
            "工作区 ID 或关联目录未落盘"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
    }
    let state = state_sample(&root, &cwd, &json!([b]), "ws_42");
    let original_state = fs::read(&state).unwrap();
    target.stage("ws_42", Some(&before), &after).unwrap();
    assert_eq!(fs::read(&state).unwrap(), original_state);
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        bytes.replacen("\"default\"", "\"ws_42\"", 1)
    );
    assert_eq!(fs::read(&identity).unwrap(), after.to_string().as_bytes());
    target.recover().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
    assert_eq!(fs::read(&identity).unwrap(), before);
    target.stage("ws_42", Some(&before), &after).unwrap();
    target.commit().unwrap();
    target.recover().unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        bytes.replacen("\"default\"", "\"ws_42\"", 1)
    );
}

#[test]
fn occupied_corrupt_or_aliased_history_cannot_be_rebound() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("A");
    fs::create_dir(&cwd).unwrap();
    let identity = root.path().join("identity.json");
    let target = Target {
        root: root.path(),
        project: &cwd,
        sid: "original",
        identity: &identity,
    };
    let (path, dir) = target.files().unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let good = format!(
        "{}\n",
        json!({"type":"system","subtype":"init","sessionId":"original","cwd":cwd,"workspaceID":"default"})
    );
    let after = json!({"workspace":"ws_42","roots":[root.path().join("B")]});
    state_sample(&root, &cwd, &after["roots"], "ws_42");
    for bad in [
        good.replace("original", "other"),
        good.replace(&json!(cwd).to_string(), "\"other\""),
        good.replace("\"workspaceID\":", "\"workspaceID\":\"x\",\"workspaceID\":"),
        good.repeat(2),
        format!("{good}{{"),
    ] {
        fs::write(&path, &bad).unwrap();
        assert!(target.stage("ws_42", None, &after).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), bad);
    }
    fs::write(&path, &good).unwrap();
    let (guard, _) = held(&path).unwrap();
    assert!(target.stage("ws_42", None, &after).is_err());
    drop(guard);
    assert!(target.stage("ws_42", Some(b"changed"), &after).is_err());
    fs::hard_link(&path, root.path().join("alias")).unwrap();
    assert!(
        target.stage("ws_42", None, &after).is_err(),
        "多个路径指向同一会话"
    );
    assert!(!dir.exists());
    assert!(!identity.exists());
    assert_eq!(fs::read_to_string(&path).unwrap(), good);
}

#[test]
fn interruption_never_overwrites_an_external_append_or_new_identity() {
    for change in [
        "backup",
        "header",
        "record",
        "append",
        "identity",
        "committed",
        "corrupt",
    ] {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("A");
        fs::create_dir(&cwd).unwrap();
        let identity = root.path().join("identity.json");
        let target = Target {
            root: root.path(),
            project: &cwd,
            sid: "original",
            identity: &identity,
        };
        let (path, dir) = target.files().unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let good = format!(
            "{}\n",
            json!({"type":"system","subtype":"init","sessionId":"original","cwd":cwd,"workspaceID":"default"})
        );
        fs::write(&path, &good).unwrap();
        let after = json!({"workspace":"ws_42","roots":[root.path().join("B")]});
        state_sample(&root, &cwd, &after["roots"], "ws_42");
        target.stage("ws_42", None, &after).unwrap();
        if change == "backup" {
            fs::write(&path, &good).unwrap();
        }
        if matches!(change, "backup" | "header") {
            fs::remove_file(&identity).unwrap();
        }
        if change == "append" {
            fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap()
                .write_all(b"{}\n")
                .unwrap();
        }
        if change == "identity" {
            fs::write(&identity, b"{\"new\":1}").unwrap();
        }
        if change == "committed" {
            fs::write(dir.join("committed"), b"ok").unwrap();
        }
        if change == "corrupt" {
            fs::write(dir.join("history"), b"bad").unwrap();
        }
        let snapshot = || (fs::read(&path).unwrap(), fs::read(&identity).ok());
        let before = snapshot();
        if matches!(change, "append" | "identity" | "corrupt") {
            assert!(target.recover().is_err());
            assert_eq!(snapshot(), before);
            assert!(dir.exists());
        } else {
            target.recover().unwrap();
            target.recover().unwrap();
            assert_eq!(
                snapshot(),
                if change == "committed" {
                    before
                } else {
                    (good.into_bytes(), None)
                }
            );
            assert!(!dir.exists());
        }
    }
}
