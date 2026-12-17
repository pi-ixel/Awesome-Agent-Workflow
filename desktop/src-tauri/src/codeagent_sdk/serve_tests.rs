//! 用本机回环服务验证自动启动协议，全程不需要真实账号，也不修改用户环境。
use super::*;
use std::{fs, path::PathBuf};

fn ready() -> Value {
    json!({
        "type":"codeagent.server.ready",
        "pid":std::process::id(),
        "version":"1.2616.01",
        "base_url":"http://127.0.0.1:40123",
        "auth":{"scheme":"bearer","token":"fake-local-test-secret"}
    })
}

#[path = "verification/project_batch.rs"]
mod project_batch;

fn read(input: &[u8]) -> Result<Discovery> {
    let exe = std::env::current_exe().unwrap();
    launcher::await_ready(
        &mut &input[..],
        std::process::id(),
        exe.to_str().unwrap(),
        exe.parent().unwrap().to_str().unwrap(),
    )
}

#[test]
fn only_the_final_event_can_supply_an_address() {
    for (path, prefix) in [
        ("", "/api/v2"),
        ("/api/v2", "/api/v2"),
        ("/api/v1", "/api/v1"),
    ] {
        let mut event = ready();
        event["base_url"] = json!(format!("http://127.0.0.1:40123{path}"));
        let lines = format!("正在初始化\r\n{{\"type\":\"server.component.ready\"}}\n{event}\r\n");
        let record = read(lines.as_bytes()).unwrap();
        assert_eq!(record.base.path(), prefix);
        assert_eq!(record.version, "1.2616.01");
        assert_eq!(record.pid, std::process::id());
    }
}

#[test]
fn rejects_nonlocal_or_invalid_ready_without_echoing_credentials() {
    for (key, replacement) in [
        ("pid", json!(0)),
        (
            "auth",
            json!({"scheme":"basic","token":"fake-local-test-secret"}),
        ),
        ("auth", json!({"scheme":"bearer","token":""})),
        ("base_url", json!("http://example.com:40123")),
        (
            "base_url",
            json!("http://127.0.0.1:40123?key=fake-local-test-secret"),
        ),
        ("base_url", json!("https://127.0.0.1:40123")),
        ("base_url", json!("http://127.0.0.1:0")),
        ("version", json!("fake-local-test-secret")),
        ("version", Value::Null),
    ] {
        let mut event = ready();
        event[key] = replacement;
        let error = read(event.to_string().as_bytes()).err().unwrap();
        assert!(!error.contains("fake-local-test-secret"));
    }
    assert!(read(b"not ready\n").is_err());
    assert!(read(&vec![b'a'; 65537]).is_err());
}

// Node 把 serve 视为入口文件。临时目录模拟安装布局，实际调用生产的启动、PID 和端口校验。
pub(super) struct Fixture {
    _root: tempfile::TempDir,
    binary: PathBuf,
    config: PathBuf,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("versions/1.2616.01/bin");
        fs::create_dir_all(&bin).unwrap();
        let mut node = std::process::Command::new("node");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            node.creation_flags(0x0800_0000);
        }
        let path = node.args(["-p", "process.execPath"]).output().unwrap();
        assert!(path.status.success());
        let program = if cfg!(windows) {
            "codeagentcli.exe"
        } else {
            "codeagentcli"
        };
        fs::copy(
            String::from_utf8(path.stdout).unwrap().trim(),
            bin.join(program),
        )
        .unwrap();
        fs::write(
            root.path().join("current.json"),
            r#"{"version":"1.2616.01","path":"versions/1.2616.01"}"#,
        )
        .unwrap();
        let config = root.path().join("测试配置 config");
        fs::create_dir(&config).unwrap();
        Self {
            binary: root.path().to_owned(),
            _root: root,
            config,
        }
    }

    pub(super) fn setup(&self, name: &str, invalid_token: bool) -> launcher::Launch {
        let dir = self.config.join(name);
        fs::create_dir_all(&dir).unwrap();
        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("scripts/mock-codeagent-sdk.mjs");
        fs::copy(script, dir.join("mock-codeagent-sdk.mjs")).unwrap();
        fs::copy(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../tests/fixtures/codeagent-1.2616.01.json"),
            dir.join("codeagent-1.2616.01.json"),
        )
        .unwrap();
        let args = if invalid_token {
            "process.argv.push('--invalid-token');"
        } else {
            ""
        };
        fs::write(
            dir.join("serve"),
            format!("{args}require('node:fs').writeFileSync('args.json',JSON.stringify(process.argv));import('./mock-codeagent-sdk.mjs')"),
        )
        .unwrap();
        launcher::Launch::automatic(self.binary.to_str().unwrap(), dir.to_str()).unwrap()
    }
}

#[tokio::test]
async fn serve_ignores_inherited_config_and_shares_the_user_root() {
    // 用独立进程设置主目录，避免并发测试读到临时环境或写入真实用户目录。
    if let Some(binary) = std::env::var_os("AAW_TEST_SERVE_BINARY") {
        let home = std::env::home_dir().unwrap();
        let expected = home.join(".cac");
        assert_eq!(crate::codeagent_config::root(&home).unwrap(), expected);
        let host = CodeAgentHost::default();
        let link = host
            .connect(binary.into_string().unwrap(), None)
            .await
            .unwrap();
        let dir = lock(&host.registry).handles[&link.handle]
            .service
            .discovery
            .config_directory();
        assert_eq!(
            PathBuf::from(dir).canonicalize().unwrap(),
            expected.canonicalize().unwrap()
        );
        host.close(&link.handle);
        host.retire();
        return;
    }
    let fixture = Fixture::new();
    fixture.setup(".cac", false);
    let other = fixture.config.join(".config/open");
    fs::create_dir_all(&other).unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "codeagent_sdk::serve_tests::serve_ignores_inherited_config_and_shares_the_user_root",
        ])
        .env("HOME", &fixture.config)
        .env("USERPROFILE", &fixture.config)
        .env("AAW_TEST_SERVE_BINARY", &fixture.binary)
        .env("CODEAGENT_CONFIG_DIR", &other)
        .env_remove("AAW_CODEAGENT_DISCOVERY")
        .env_remove("AAW_CODEAGENT_LAUNCH")
        .status()
        .unwrap();
    assert!(status.success());
    assert_eq!(fs::read_dir(other).unwrap().count(), 0);
}

#[tokio::test]
async fn shared_serve_registers_one_process_gateway_before_any_session() {
    let fixture = Fixture::new();
    let host = CodeAgentHost::default();
    let spec = fixture.setup("shared", false);
    let first = host
        .prepare(move || Ok(Source::Launch(spec)))
        .await
        .unwrap();
    let args: Vec<String> =
        serde_json::from_slice(&fs::read(fixture.config.join("shared/args.json")).unwrap())
            .unwrap();
    let path = PathBuf::from(
        &args[args
            .iter()
            .position(|arg| arg == "--plugin-dir")
            .expect("missing process gateway")
            + 1],
    );
    let manifest: Value =
        serde_json::from_slice(&fs::read(path.join(".mcp.json")).unwrap()).unwrap();
    let servers = manifest["mcpServers"].as_object().unwrap();
    assert_eq!(servers.len(), 1);
    assert!(
        servers["session"]["url"]
            .as_str()
            .unwrap()
            .starts_with("http://127.0.0.1:")
    );
    let spec = fixture.setup("shared", false);
    let second = host
        .prepare(move || Ok(Source::Launch(spec)))
        .await
        .unwrap();
    host.close(&first.handle);
    assert!(path.exists());
    assert_eq!(lock(&host.registry).managed.len(), 1);
    host.close(&second.handle);
    host.retire();
    assert!(!path.exists());
}

#[tokio::test]
async fn authenticated_probe_and_hot_switch_preserve_previous_handles() {
    let fixture = Fixture::new();
    let host = CodeAgentHost::default();
    let open = |launch| host.prepare(move || Ok(Source::Launch(launch)));
    let first = fixture.setup("first", false);
    let second = fixture.setup("first", false);
    let (a, b) = tokio::join!(open(first), open(second));
    let (a, b) = (a.unwrap(), b.unwrap());
    {
        let registry = lock(&host.registry);
        assert_eq!(registry.managed.len(), 1);
        let service = &registry.handles[&a.handle].service;
        assert!(Arc::ptr_eq(service, &registry.handles[&b.handle].service));
        assert_eq!(service.discovery.base.path(), "/api/v2");
        assert!(
            !serde_json::to_string(&a)
                .unwrap()
                .contains(&service.discovery.token)
        );
    }
    assert!(!fixture.config.join("first/server.json").exists());
    host.close(&b.handle);
    // 公开健康接口正常，错误令牌必须在发布句柄之前被拦住。
    let error = open(fixture.setup("bad", true)).await.err().unwrap();
    assert!(error.contains("401"));
    assert_eq!(lock(&host.registry).handles.len(), 1);
    let new = open(fixture.setup("new", false)).await.unwrap();
    assert_eq!(lock(&host.registry).managed.len(), 2);
    for handle in [&a.handle, &new.handle] {
        let health = host
            .request(handle, "global.health", Map::new())
            .await
            .unwrap();
        assert_eq!(health["healthy"], true);
    }
    // 切回仍有会话的旧路径时复用原进程，关闭另一条连接后只保留当前服务。
    let back = open(fixture.setup("first", false)).await.unwrap();
    let old_request = lock(&host.registry).handles[&new.handle].service.clone();
    host.close(&a.handle);
    assert_eq!(lock(&host.registry).managed.len(), 2);
    host.close(&new.handle);
    assert_eq!(lock(&host.registry).managed.len(), 1);
    assert!(old_request.discovery.check_listener().is_err());
    host.close(&back.handle);
    host.retire();
    assert!(lock(&host.registry).managed.is_empty());
}

#[tokio::test]
async fn dead_serve_is_replaced_and_the_old_handle_never_retargets() {
    let fixture = Fixture::new();
    let host = CodeAgentHost::default();
    let open = || {
        let launch = fixture.setup("restart", false);
        host.prepare(move || Ok(Source::Launch(launch)))
    };
    let first = open().await.unwrap();
    lock(&host.registry).managed[0].1.simulate_exit();
    let error = host
        .request(&first.handle, "global.health", Map::new())
        .await
        .unwrap_err();
    assert!(error.starts_with("SDK_NOT_SENT SDK_DISCONNECTED "));
    let next = open().await.unwrap();
    assert!(
        host.request(&first.handle, "global.health", Map::new())
            .await
            .is_err()
    );
    assert_eq!(
        host.request(&next.handle, "global.health", Map::new())
            .await
            .unwrap()["healthy"],
        true
    );
    assert_eq!(lock(&host.registry).managed.len(), 1);
    host.retire();
}

// 复现同一 cwd 的 POST 始终返回首个工作区。工作区只在启动时加载，会话在打开时读取。
fn workspace_serve(fixture: &Fixture, history: &std::path::Path) -> launcher::Launch {
    let launch = fixture.setup(".cac", false);
    let config = fixture.config.join(".cac");
    fs::write(
        config.join("serve"),
        format!(
            "process.env.AAW_CODEAGENT_MOCK_LOG='requests.jsonl';process.argv.push('--fixture-history',{});import('./mock-codeagent-sdk.mjs')",
            json!(history)
        ),
    )
    .unwrap();
    launch
}

#[tokio::test]
async fn managed_serve_reopens_old_session_after_workspace_collision() {
    workspace_collision("session.get", false, false).await;
}

#[tokio::test]
async fn managed_serve_creates_new_session_after_workspace_collision() {
    workspace_collision("session.create", false, false).await;
}

#[tokio::test]
async fn managed_serve_keeps_other_session_alive_on_workspace_collision() {
    workspace_collision("session.get", true, false).await;
}

#[tokio::test]
async fn shared_empty_workspace_does_not_grant_foreign_sessions_additional_roots() {
    workspace_collision("session.get", false, true).await;
}

#[tokio::test]
async fn active_reply_blocks_offline_workspace_repair_without_killing_the_serve() {
    workspace_collision("active", true, false).await;
}

async fn workspace_collision(operation: &str, busy: bool, shared: bool) {
    let active = operation == "active";
    let operation = if active { "session.get" } else { operation };
    use crate::session_layout::SessionIdentity;
    let fixture = Fixture::new();
    let config = fixture.config.join(".cac");
    let data = fixture.config.join("AAW");
    let cwd = fixture.config.join("项目 A");
    let b = fixture.config.join("关联 B");
    let state = config.join("state/codeagent-server.jsonl");
    let history = config
        .join("projects")
        .join(crate::codeagent_history::project_slug(
            cwd.to_str().unwrap(),
        ))
        .join("old.jsonl");
    for dir in [
        cwd.as_path(),
        b.as_path(),
        state.parent().unwrap(),
        history.parent().unwrap(),
    ] {
        fs::create_dir_all(dir).unwrap();
    }
    let empty = json!({"id":"ws_8","cwd":cwd,"directory":cwd,"additional_roots":[],"env":{},"permission_policy":{"mode":"default"},"created_at":"2026-12-16T04:30:00Z","updated_at":"2026-12-16T04:30:00Z"});
    let before = format!("{empty}\n");
    fs::write(&state, &before).unwrap();
    let init =
        json!({"type":"system","subtype":"init","sessionId":"old","cwd":cwd,"workspaceID":"ws_8"});
    let user = json!({"info":{"id":"u","role":"user","sessionID":"old"},"parts":[{"type":"text","text":"保留 ws_8"}]});
    let original = format!("{init}\n{user}\n");
    fs::write(&history, &original).unwrap();
    let owner = SessionIdentity::new("codeagent", cwd.to_str().unwrap(), Some("old")).unwrap();
    let session = owner.ensure(&data).unwrap();
    fs::write(session.join("messages.json"), json!([user]).to_string()).unwrap();
    let key = format!(
        "aaw-desktop/session-projects/v3/codeagent/{}/old",
        percent_encoding::utf8_percent_encode(&owner.project, percent_encoding::NON_ALPHANUMERIC)
    );
    crate::storage_preferences::write_record(
        &session.join("composer.json"),
        &json!({key:json!({"paths":[b]}).to_string()}),
    )
    .unwrap();

    if shared {
        let mut foreign = init.clone();
        foreign["sessionId"] = json!("native");
        fs::write(
            history.with_file_name("native.jsonl"),
            format!("{foreign}\n"),
        )
        .unwrap();
    }
    let spec = workspace_serve(&fixture, &history);
    let host = CodeAgentHost::default();
    let catalog = host
        .prepare(move || Ok(Source::Launch(spec)))
        .await
        .unwrap();
    assert_eq!(catalog.version, "1.2616.01");
    let grant = |method: &str, roots: Value| {
        let scope: scope::Scope = serde_json::from_value(json!({
            "directory":cwd, "project":cwd, "roots":roots, "servers":[],
            "operation":method, "source":(method == "session.get").then_some("old")
        }))
        .unwrap();
        scope.check().unwrap();
        let session = Arc::new(scope::Session::new(
            scope,
            crate::mcp_management::empty_plugins(),
            data.clone(),
        ));
        let mut registry = lock(&host.registry);
        let service = registry.handles[&catalog.handle].service.clone();
        registry.grant(service, None, Some(session)).unwrap().handle
    };
    let create = || {
        Map::from_iter([
            ("directory".into(), json!(cwd)),
            ("permission_mode".into(), json!("default")),
        ])
    };
    let load = |id: &str| {
        Map::from_iter([
            ("directory".into(), json!(cwd)),
            ("sessionID".into(), json!(id)),
        ])
    };
    let existing = if busy {
        let handle = grant("session.create", json!([]));
        let session = host
            .request(&handle, "session.create", create())
            .await
            .unwrap();
        Some((handle, session))
    } else {
        None
    };
    if active {
        let (h, s) = existing.as_ref().unwrap();
        host.subscribe(
            h.clone(),
            cwd.to_str().unwrap().into(),
            None,
            "active".into(),
            Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        let mut params = load(s["id"].as_str().unwrap());
        params.insert("permission_mode".into(), json!("default"));
        params.insert("parts".into(), json!([{"type":"text","text":"[hold]"}]));
        host.request(h, "session.promptAsync", params)
            .await
            .unwrap();
    }
    let handle = grant(operation, json!([b]));
    let restore = operation == "session.get";
    let opened = host
        .request(
            &handle,
            operation,
            if restore { load("old") } else { create() },
        )
        .await;
    let log = fs::read_to_string(config.join("requests.jsonl")).unwrap();
    let requests: Vec<Value> = log
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    let posts = |path: &str| {
        requests
            .iter()
            .filter(|r| r["method"] == "POST" && r["path"] == path)
            .count()
    };
    if let Some((other, session)) = existing {
        if active {
            assert!(opened.unwrap_err().contains("正在执行任务"));
            assert_eq!(fs::read_to_string(&state).unwrap(), before);
            assert_eq!(fs::read_to_string(&history).unwrap(), original);
        } else {
            let info = opened.expect("同一服务的空闲会话不应阻止项目补绑");
            assert_eq!(info["id"], "old");
            if info["bindingPending"] == true {
                host.request(&handle, "session.confirmBinding", load("old"))
                    .await
                    .unwrap();
            }
        }
        let id = session["id"].as_str().unwrap();
        assert_eq!(
            host.request(&other, "session.get", load(id)).await.unwrap()["id"],
            id
        );
    } else {
        assert_eq!(posts("/workspaces"), 1, "同一目录的创建冲突只处理一次");
        let info = opened.unwrap();
        let id = info["workspaceID"].as_str().unwrap();
        if shared {
            assert_ne!(id, "ws_8");
        } else {
            assert_eq!(id, "ws_8", "仅被该项目使用的工作区保留原 ID");
        }
        // 恢复后原目录查询句柄仍应命中新进程，补全后的实体可回读。
        let saved = fs::read_to_string(&state).unwrap();
        assert_ne!(saved, before);
        let rows: Vec<Value> = saved
            .lines()
            .map(|row| serde_json::from_str(row).unwrap())
            .collect();
        if shared {
            assert!(saved.starts_with(&before));
        }
        assert_eq!(rows.len(), if shared { 2 } else { 1 });
        let row = rows.last().unwrap();
        assert_eq!(row["id"], id);
        assert_eq!(row["cwd"], json!(cwd));
        assert_eq!(row["additional_roots"], json!([b]));
        for row in rows {
            let params = Map::from_iter([("workspaceId".into(), row["id"].clone())]);
            let found = host
                .request(&catalog.handle, "workspaces.get", params)
                .await
                .unwrap();
            assert_eq!(found["id"], row["id"]);
            assert_eq!(found["additional_roots"], row["additional_roots"]);
        }
        if restore {
            assert_eq!(info["id"], "old");
            assert_eq!(info["bindingPending"] == true, shared);
            let history_page = host
                .request(&handle, routes::MESSAGE_PAGE, load("old"))
                .await
                .unwrap();
            assert_eq!(history_page["data"], json!([user]));
            if shared {
                host.request(&handle, "session.confirmBinding", load("old"))
                    .await
                    .unwrap();
            }

            assert_eq!(
                fs::read_to_string(&history).unwrap(),
                original.replacen("ws_8", id, 1)
            );
        } else {
            assert_ne!(info["id"], "old");
            // 新会话也会触发项目补绑。等事务提交后再检查原文，避免在独占写入时读取。
            let mappings = data.join("agents/codeagent/runtimes/sdk/workspaces");
            tokio::time::timeout(Duration::from_secs(5), async {
                while !fs::read_dir(&mappings).unwrap().flatten().any(|f| {
                    f.path().extension().is_some_and(|ext| ext == "migrated")
                        && fs::read_to_string(f.path()).ok().as_deref() == Some(id)
                }) {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .expect("新会话应为同项目旧会话完成补绑");
            assert_eq!(
                fs::read_to_string(&history).unwrap(),
                original.replacen("ws_8", id, 1)
            );
        }
    }
    assert_eq!(posts("/session"), usize::from(!restore || busy));
    let starts = requests.iter().filter(|r| r["ready"] == true).count();
    assert_eq!(starts, if active { 1 } else { 2 });
    host.retire();
}
