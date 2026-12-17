//! 真实受管子进程、HTTP、AAW 索引与隔离的 .cac，模拟 CodeAgent 的协议响应。
use super::*;
use crate::session_layout::SessionIdentity;

fn check_owner(data: &std::path::Path, root: &std::path::Path, sid: &str) -> Result<()> {
    let spec:scope::Scope = serde_json::from_value(json!({"directory":root,"project":root,"roots":[root.join("B")],"servers":[],"operation":"session.get","source":sid})).unwrap();
    project_workspace::Project { spec: &spec, data }.require_owner(sid)
}

#[test]
fn f1_only_history_identifies_the_owner_and_all_indexes_stay_intact() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path();
    let a = data.join("A");
    let b = data.join("B");
    let register = |root: &std::path::Path| {
        let owner = SessionIdentity::new("codeagent", root.to_str().unwrap(), Some("old")).unwrap();
        let dir = owner.ensure(data).unwrap();
        fs::write(dir.join("composer.json"), b"draft").unwrap();
        dir
    };
    let real = register(&a);
    assert!(
        check_owner(data, &a, "old").is_err(),
        "仅草稿不能作为归属证据"
    );
    fs::write(real.join("messages.json"), b"[1]").unwrap();
    check_owner(data, &a, "old").unwrap();
    let other = register(&b);
    let third = register(&data.join("C"));
    let before = [&real, &other, &third].map(|dir| {
        let path = dir
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("sessions-index.json");
        let bytes = fs::read(&path).unwrap();
        (path, bytes)
    });
    check_owner(data, &a, "old").unwrap();
    assert!(check_owner(data, &b, "old").is_err());
    fs::write(other.join("messages.json"), b"[2]").unwrap();
    for root in [&a, &b] {
        assert!(
            check_owner(data, root, "old")
                .unwrap_err()
                .contains("无法确认旧会话所属项目")
        );
    }
    for (path, bytes) in before {
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
    for dir in [real, other, third] {
        assert_eq!(fs::read(dir.join("composer.json")).unwrap(), b"draft");
    }
    assert_eq!(
        crate::session_layout::indexed_sessions(data, Some("codeagent"))
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn f1_legacy_acp_and_sdk_snapshots_count_once_even_after_switching_modes() {
    use crate::session_runtime_store::{Mode, activate};
    for (source, target) in [(Mode::Acp, Mode::Sdk), (Mode::Sdk, Mode::Acp)] {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let a = data.join("A");
        let owner = SessionIdentity::new("codeagent", a.to_str().unwrap(), Some("old")).unwrap();
        let legacy = owner.ensure(data).unwrap();
        SessionIdentity::new(
            "codeagent",
            data.join("other").to_str().unwrap(),
            Some("old"),
        )
        .unwrap()
        .ensure(data)
        .unwrap();
        activate(data, &owner, source).unwrap();
        let history = owner.ensure(data).unwrap().join("messages.json");
        fs::write(&history, b"[1]").unwrap();
        check_owner(data, &a, "old").unwrap();
        activate(data, &owner, target).unwrap();
        check_owner(data, &a, "old").unwrap();
        fs::write(legacy.join("messages.json"), b"[2]").unwrap();
        check_owner(data, &a, "old").unwrap();
        fs::remove_file(&history).unwrap();
        check_owner(data, &a, "old").unwrap();
    }
}

#[test]
fn f1_unreadable_project_index_never_becomes_a_missing_owner() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path();
    let a = data.join("A");
    let dir = SessionIdentity::new("codeagent", a.to_str().unwrap(), Some("old"))
        .unwrap()
        .ensure(data)
        .unwrap();
    fs::write(
        dir.parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("sessions-index.json"),
        b"{",
    )
    .unwrap();
    fs::write(dir.join("identity.json"), b"{").unwrap();
    assert!(
        check_owner(data, &a, "old")
            .unwrap_err()
            .contains("无法读取原会话项目索引")
    );
}

#[tokio::test]
async fn hundred_histories_share_one_workspace_and_reopen_after_restart() {
    let fixture = Fixture::new();
    let config = fixture.config.join(".cac");
    let data = fixture.config.join("AAW");
    let cwd = fixture.config.join("百条历史 A");
    let b = fixture.config.join("关联 B");
    let state = config.join("state/codeagent-server.jsonl");
    let histories = config
        .join("projects")
        .join(crate::codeagent_history::project_slug(
            cwd.to_str().unwrap(),
        ));
    for dir in [
        cwd.as_path(),
        b.as_path(),
        state.parent().unwrap(),
        &histories,
    ] {
        fs::create_dir_all(dir).unwrap();
    }
    let workspace = json!({"id":"ws_18","cwd":cwd,"additional_roots":[b]});
    fs::write(&state, format!("{workspace}\n")).unwrap();
    let mut samples = vec![];
    for i in 0..100 {
        let sid = format!("history_{i}");
        let path = histories.join(format!("{sid}.jsonl"));
        let header = json!({"type":"system","subtype":"init","sessionId":sid,"cwd":cwd,"workspaceID":"default"});
        let message = json!({"info":{"id":format!("u{i}"),"sessionID":sid,"role":"user"},"parts":[{"type":"text","text":format!("第{i}条 default")} ]});
        let original = format!("{header}\n{message}\n");
        fs::write(&path, &original).unwrap();
        let owner = SessionIdentity::new("codeagent", cwd.to_str().unwrap(), Some(&sid)).unwrap();
        let session = owner.ensure(&data).unwrap();
        fs::write(session.join("messages.json"), json!([message]).to_string()).unwrap();
        // 同时覆盖首次打开和后台补绑的重复登记。空壳有草稿，无消息。
        if i == 53 || i == 3 {
            for name in ["other-project", "third-project"] {
                let other = SessionIdentity::new(
                    "codeagent",
                    fixture.config.join(name).to_str().unwrap(),
                    Some(&sid),
                )
                .unwrap();
                fs::write(other.ensure(&data).unwrap().join("composer.json"), b"draft").unwrap();
            }
        }
        let draft = session.join("composer.json");
        fs::write(&draft, json!({"text":sid}).to_string()).unwrap();
        samples.push((sid, path, draft, original, message));
    }
    let log = config.join("requests.jsonl");
    let count = |prefix: &str| {
        fs::read_to_string(&log)
            .unwrap()
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|r| r["path"].as_str().is_some_and(|p| p.starts_with(prefix)))
            .count()
    };
    let mut stamps = vec![];
    for pass in 0..2 {
        let spec = workspace_serve(&fixture, &samples[0].1);
        let host = CodeAgentHost::default();
        let catalog = host
            .prepare(move || Ok(Source::Launch(spec)))
            .await
            .unwrap();
        for n in 0..100 {
            let i = (n * 37 + 53 + pass * 11) % 100;
            let (sid, _, _, _, message) = &samples[i];
            let scope:scope::Scope = serde_json::from_value(json!({"directory":cwd,"project":cwd,"roots":[b],"servers":[],"operation":"session.get","source":sid})).unwrap();
            scope.check().unwrap();
            let session = Arc::new(scope::Session::new(
                scope,
                crate::mcp_management::empty_plugins(),
                data.clone(),
            ));
            let handle = {
                let mut registry = lock(&host.registry);
                let service = registry.handles[&catalog.handle].service.clone();
                registry.grant(service, None, Some(session)).unwrap().handle
            };
            let load = || {
                Map::from_iter([
                    ("directory".into(), json!(cwd)),
                    ("sessionID".into(), json!(sid)),
                ])
            };
            let info = host.request(&handle, "session.get", load()).await.unwrap();
            assert_eq!(info["id"], *sid);
            assert_eq!(info["workspaceID"], "ws_18");
            let page = host
                .request(&handle, routes::MESSAGE_PAGE, load())
                .await
                .unwrap();
            assert_eq!(page["data"], json!([message]));
            if pass == 0 && n == 0 {
                assert_eq!(info["bindingPending"], true);
                host.request(&handle, "session.confirmBinding", load())
                    .await
                    .unwrap();
                let mappings = data.join("agents/codeagent/runtimes/sdk/workspaces");
                tokio::time::timeout(Duration::from_secs(30), async {
                    while !fs::read_dir(&mappings)
                        .unwrap()
                        .flatten()
                        .any(|f| f.path().extension().is_some_and(|x| x == "migrated"))
                    {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                })
                .await
                .expect("首次进入应后台完成其余 99 个文件");
                assert_eq!(count("/session/history_"), 2, "补绑不逐条访问 SDK");
                for (id, path, draft, original, _) in &samples {
                    assert_eq!(
                        fs::read_to_string(path).unwrap(),
                        original.replacen("default", "ws_18", 1)
                    );
                    assert_eq!(
                        fs::read_to_string(draft).unwrap(),
                        json!({"text":id}).to_string()
                    );
                    stamps.push(fs::metadata(path).unwrap().modified().unwrap());
                }
            } else {
                assert!(info.get("bindingPending").is_none());
            }
            if n == 99 {
                host.subscribe(
                    handle.clone(),
                    cwd.to_str().unwrap().into(),
                    Some("ws_18".into()),
                    "listen".into(),
                    Channel::new(|_| Ok(())),
                )
                .await
                .unwrap();
                let mut params = load();
                params.insert("permission_mode".into(), json!("default"));
                params.insert("parts".into(), json!([{"type":"text","text":"继续"}]));
                host.request(&handle, "session.promptAsync", params)
                    .await
                    .unwrap();
            }
            host.close(&handle);
        }
        assert_eq!(
            count("/workspaces"),
            2 + pass,
            "首次列表和详情，重启后只核对一次"
        );
        assert_eq!(count("/workspaces/ws_18"), 1 + pass);
        for (i, (_, path, _, _, _)) in samples.iter().enumerate() {
            assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), stamps[i]);
        }
        host.retire();
    }
    let identities = data.join("agents/codeagent/runtimes/sdk/identities");
    let mut checked = 0;
    for file in fs::read_dir(identities)
        .unwrap()
        .flatten()
        .map(|f| f.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
    {
        let record: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        assert_eq!(record["workspace"], "ws_18");
        assert!(record.get("roots").is_none(), "会话不应保存关联目录副本");
        checked += 1;
    }
    assert_eq!(checked, 100);
}
