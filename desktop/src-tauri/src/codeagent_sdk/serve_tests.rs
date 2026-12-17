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
