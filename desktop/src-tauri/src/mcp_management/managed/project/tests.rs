use super::*;
use tempfile::{TempDir, tempdir};

struct Fixture {
    root: TempDir,
    home: TempDir,
    a: TempDir,
    b: TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            root: tempdir().unwrap(),
            home: tempdir().unwrap(),
            a: tempdir().unwrap(),
            b: tempdir().unwrap(),
        }
    }
    fn path(&self) -> PathBuf {
        self.home.path().join(".cac.json")
    }
    fn a(&self) -> &str {
        self.a.path().to_str().unwrap()
    }
    fn b(&self) -> &str {
        self.b.path().to_str().unwrap()
    }
    fn update(&self, change: Change<Definition>) {
        let current = snapshot(self.root.path(), AGENT).unwrap().revision;
        // 旧版同步用例通过全局开关验证备份与旧凭证的撤销。项目级授权另测。
        let scope = if matches!(change, Change::Toggle { .. }) {
            None
        } else {
            Some(self.a())
        };
        let legacy = match &change {
            Change::Save { draft, .. } => Some(draft.name.clone()),
            _ => None,
        };
        change_for_project(self.root.path(), AGENT, &current, change, scope).unwrap();
        if let Some(name) = legacy {
            self.update(Change::Toggle {
                name,
                enabled: true,
            });
        }
    }
    fn save(&self, name: &str, url: &str, previous: Option<&str>) {
        self.update(Change::Save {
            previous_name: previous.map(str::to_owned),
            draft: Definition {
                name: name.into(),
                transport: "http".into(),
                url: url.into(),
                headers: vec![],
                description: String::new(),
            },
        });
    }
    fn read(&self) -> Value {
        serde_json::from_slice(&fs::read(self.path()).unwrap()).unwrap()
    }
    fn sync(&self, directory: &str, sources: &[(&str, &str)]) -> Sync {
        sync(
            self.root.path(),
            self.home.path(),
            directory,
            sources
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect(),
            None,
        )
        .unwrap()
    }
    fn confirm(&self, state: &Sync, name: &str) {
        confirm(
            self.root.path(),
            self.home.path(),
            self.a(),
            &state.revision,
            &[name.to_owned()],
        )
        .unwrap();
    }
}

const URL: &str = "https://example.invalid/mcp";

#[test]
fn v11_local_only_is_idempotent_and_does_not_change_other_projects_or_shared_files() {
    let f = Fixture::new();
    let initial = json!({
        "mcpServers":{"keep":{"command":"local-tool"}},
        "projects":{ (f.a()):{"setting":true}, (f.b()):{"mcpServers":{"other":{"command":"other"}}} }
    });
    fs::write(f.path(), initial.to_string()).unwrap();
    let shared = f.a.path().join(".mcp.json");
    let shared_bytes = br#"{"mcpServers":{"hello":{"command":"keep"}}}"#;
    fs::write(&shared, shared_bytes).unwrap();
    f.save("demo", URL, None);
    // 先打开 B 也不能把 A 的托管条目写进去。
    let other = f.sync(f.b(), &[]);
    assert!(
        other
            .entries
            .iter()
            .any(|e| e.name == "demo" && e.ownership == "elsewhere")
    );
    assert_eq!(f.read(), initial);
    let state = f.sync(f.a(), &[]);
    assert!(
        state
            .entries
            .iter()
            .any(|e| e.name == "demo" && e.pending_reload && e.source == "local")
    );
    let saved = f.read();
    assert_eq!(saved["mcpServers"], initial["mcpServers"]);
    assert_eq!(saved["projects"][f.b()], initial["projects"][f.b()]);
    assert_eq!(saved["projects"][f.a()]["setting"], true);
    assert_eq!(saved["projects"][f.a()]["mcpServers"]["demo"]["url"], URL);
    assert_eq!(fs::read(&shared).unwrap(), shared_bytes);
    f.confirm(&state, "demo");
    let again = f.sync(f.a(), &[("demo", "local")]);
    assert!(!again.entries.iter().any(|e| e.pending_reload));
    assert_eq!(f.read(), saved);
    assert_eq!(
        fs::read(f.home.path().join(".cac.json.aaw-mcp.bak")).unwrap(),
        initial.to_string().as_bytes()
    );
    // 原先 ACP 管理仍能读取此项。
    assert_eq!(resolve(f.root.path(), AGENT, &[]).unwrap().servers.len(), 1);
}

#[test]
fn v12_equivalent_native_is_reused_and_differing_or_unverified_sources_are_untouched() {
    let f = Fixture::new();
    let initial = json!({
        "mcpServers":{
            "same":{"type":"http","url":URL,"headers":{}},
            "different":{"type":"http","url":URL,"headers":{"Authorization":"private"}}
        }
    });
    fs::write(f.path(), initial.to_string()).unwrap();
    for name in ["same", "different", "runtime"] {
        f.save(name, URL, None);
    }
    let state = f.sync(
        f.a(),
        &[
            ("same", "user"),
            ("different", "user"),
            ("runtime", "dynamic"),
        ],
    );
    assert_eq!(
        state
            .entries
            .iter()
            .find(|e| e.name == "same")
            .unwrap()
            .ownership,
        "reused"
    );
    assert_eq!(
        state
            .entries
            .iter()
            .filter(|e| e.ownership == "conflict")
            .count(),
        2
    );
    assert!(!serde_json::to_string(&state).unwrap().contains("private"));
    assert!(!ledger_path(f.root.path(), &project_key(f.a()).unwrap()).exists());
    f.update(Change::Remove {
        name: "same".into(),
    });
    f.sync(f.a(), &[("runtime", "dynamic")]);
    assert_eq!(f.read(), initial);
    assert!(!f.home.path().join(".cac.json.aaw-mcp.bak").exists());
}

#[test]
fn v12_external_edits_including_missing_fields_prevent_confirmation_and_cleanup() {
    let f = Fixture::new();
    f.save("demo", URL, None);
    let state = f.sync(f.a(), &[]);
    let mut modified = f.read();
    modified["projects"][f.a()]["mcpServers"]["demo"]["timeout"] = json!(4000);
    fs::write(f.path(), modified.to_string()).unwrap();
    assert!(
        confirm(
            f.root.path(),
            f.home.path(),
            f.a(),
            &state.revision,
            &["demo".into()]
        )
        .is_err()
    );
    f.save("demo", "https://changed.invalid/", Some("demo"));
    let status = f.sync(f.a(), &[("demo", "local")]);
    assert_eq!(status.entries[0].ownership, "conflict");
    f.update(Change::Remove {
        name: "demo".into(),
    });
    assert_eq!(f.sync(f.a(), &[]).entries[0].ownership, "conflict");
    assert_eq!(f.read(), modified);
}

#[test]
fn v13_pending_reload_retries_without_writing_then_disable_restart_and_delete() {
    let f = Fixture::new();
    f.save("demo", URL, None);
    f.confirm(&f.sync(f.a(), &[]), "demo");
    let previous = f.read();
    f.save("demo", "https://example.invalid/new", Some("demo"));
    let update = f.sync(f.a(), &[("demo", "local")]);
    assert!(update.entries[0].pending_reload);
    let saved = f.read();
    assert_eq!(
        saved["projects"][f.a()]["mcpServers"]["demo"]["url"],
        "https://example.invalid/new"
    );
    // 重载回执丢失，重新核对不应覆盖备份。
    let retry = f.sync(f.a(), &[("demo", "local")]);
    assert!(retry.entries[0].pending_reload);
    assert_eq!(retry.revision, update.revision);
    let backup: Value =
        serde_json::from_slice(&fs::read(f.home.path().join(".cac.json.aaw-mcp.bak")).unwrap())
            .unwrap();
    assert_eq!(backup, previous);
    f.confirm(&retry, "demo");
    f.update(Change::Toggle {
        name: "demo".into(),
        enabled: false,
    });
    let disabled = f.sync(f.a(), &[("demo", "local")]);
    assert!(disabled.entries[0].pending_reload);
    assert_eq!(disabled.entries[0].configuration, "disabled");
    f.confirm(&disabled, "demo");
    let restart = f.sync(f.a(), &[]);
    assert_eq!(restart.entries[0].configuration, "disabled");
    assert!(!restart.entries[0].pending_reload);
    assert!(
        f.read()["projects"][f.a()]["mcpServers"]
            .get("demo")
            .is_none()
    );
    f.update(Change::Remove {
        name: "demo".into(),
    });
    assert!(f.sync(f.a(), &[]).entries.is_empty());
    f.save("demo", URL, None);
    f.confirm(&f.sync(f.a(), &[]), "demo");
    f.update(Change::Remove {
        name: "demo".into(),
    });
    let deleted = f.sync(f.a(), &[("demo", "local")]);
    assert_eq!(deleted.entries[0].configuration, "removed");
    f.confirm(&deleted, "demo");
    assert!(f.sync(f.a(), &[]).entries.is_empty());
}

#[test]
fn v15_protected_services_reuse_stdio_relay_with_no_credentials_and_require_current_project() {
    let f = Fixture::new();
    f.save("protected", URL, None);
    let revision = snapshot(f.root.path(), AGENT).unwrap().revision;
    set_tools(
        f.root.path(),
        AGENT,
        "protected",
        &revision,
        vec!["write".into()],
        false,
    )
    .unwrap();
    let state = f.sync(f.a(), &[]);
    let config = f.read();
    let item = &config["projects"][f.a()]["mcpServers"]["protected"];
    assert_eq!(item["type"], "stdio");
    let key = item["args"][1].as_str().unwrap();
    let binding = item["args"][3].as_str().unwrap();
    assert!(
        relay_config(
            f.root.path(),
            f.home.path(),
            f.b(),
            key,
            "protected",
            binding
        )
        .is_err()
    );
    f.confirm(&state, "protected");
    assert!(
        relay_config(
            f.root.path(),
            f.home.path(),
            f.a(),
            key,
            "protected",
            binding
        )
        .is_ok()
    );
    f.update(Change::Toggle {
        name: "protected".into(),
        enabled: false,
    });
    assert!(
        relay_config(
            f.root.path(),
            f.home.path(),
            f.a(),
            key,
            "protected",
            binding
        )
        .is_err()
    );
    f.update(Change::Save {
        previous_name: None,
        draft: serde_json::from_value(json!({
            "name":"auth", "transport":"http", "url":URL, "headers":[
                {"name":"Authorization","source":"environment","reference":"TEST_PRIVATE_KEY","prefix":"Bearer "}
            ]
        })).unwrap(),
    });
    f.sync(f.a(), &[]);
    let config = f.read().to_string();
    for field in ["Authorization", "Bearer", "TEST_PRIVATE_KEY", URL] {
        assert!(!config.contains(field));
    }
    assert!(config.contains("--aaw-managed-mcp"));
    f.save("aaw-remote-project", URL, None);
    assert!(
        f.sync(f.a(), &[])
            .entries
            .iter()
            .any(|e| e.name == "aaw-remote-project" && e.ownership == "conflict")
    );
    assert!(!f.read().to_string().contains("aaw-remote-project"));
}

#[test]
fn scoped_plugins_never_modify_native_settings_or_reuse_revoked_grants() {
    let f = Fixture::new();
    fs::write(f.path(), br#"{"mcpServers":{}}"#).unwrap();
    let before = fs::read(f.path()).unwrap();
    let root = f.root.path();
    change_for_project(
        root,
        AGENT,
        &snapshot(root, AGENT).unwrap().revision,
        Change::Save {
            previous_name: None,
            draft: Definition {
                name: "metrics".into(),
                transport: "http".into(),
                url: "https://example.org/mcp".into(),
                headers: vec![],
                description: String::new(),
            },
        },
        Some(f.a()),
    )
    .unwrap();
    let a = sdk_resolve(root, f.a(), &[]).unwrap();
    let binding = &a.bindings["metrics"];
    assert!(live_policy(root, AGENT, "metrics", binding).is_ok());
    assert!(
        snapshot_for_project(root, AGENT, Some(f.a()))
            .unwrap()
            .entries[0]
            .entry
            .enabled
    );
    assert!(
        !snapshot_for_project(root, AGENT, Some(f.b()))
            .unwrap()
            .entries[0]
            .entry
            .enabled
    );
    assert!(sdk_resolve(root, f.b(), &[]).unwrap().servers.is_empty());
    let row = inventory(
        root,
        f.home.path(),
        f.a(),
        BTreeMap::from([("plugin:aaw:metrics".to_string(), "dynamic".to_string())]),
        None,
    )
    .unwrap();
    assert_eq!(row.entries[0].ownership, "managed");
    for enabled in [false, true] {
        let revision = snapshot(root, AGENT).unwrap().revision;
        change_for_project(
            root,
            AGENT,
            &revision,
            Change::Toggle {
                name: "metrics".into(),
                enabled,
            },
            Some(f.a()),
        )
        .unwrap();
        assert!(live_policy(root, AGENT, "metrics", binding).is_err());
    }
    // SDK 项目授权不会顺带开启 ACP 的全局转发。
    assert!(!snapshot(root, AGENT).unwrap().entries[0].entry.enabled);
    assert!(!sdk_resolve(root, f.a(), &[]).unwrap().servers.is_empty());
    // 共享入口已注册时，单个服务不再有独立的原生插件名。其连接仍需逐项确认。
    let shared = inventory(
        root,
        f.home.path(),
        f.a(),
        BTreeMap::from([("plugin:aaw:session".into(), "dynamic".into())]),
        Some("plugin:aaw:metrics"),
    )
    .unwrap();
    assert_eq!(shared.entries.len(), 1);
    assert_eq!(shared.entries[0].name, "plugin:aaw:metrics");
    assert!(shared.entries[0].issue.is_none());
    assert!(!shared.entries[0].pending_reload);
    let missing = inventory(root, f.home.path(), f.a(), BTreeMap::new(), None).unwrap();
    assert!(
        missing.entries[0]
            .issue
            .as_ref()
            .unwrap()
            .contains("尚未加载")
    );
    assert_eq!(fs::read(f.path()).unwrap(), before);
    assert!(!f.a.path().join(".mcp.json").exists());
    assert!(
        sdk_resolve(root, f.a(), &["metrics".into()])
            .unwrap()
            .servers
            .is_empty()
    );
}
