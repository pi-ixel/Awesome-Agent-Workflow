use super::*;
use std::{cell::RefCell, fs};

struct Fixture {
    dir: tempfile::TempDir,
    cache: PathBuf,
    tools: Tools,
}

fn shim(path: &Path, file: &str) {
    #[cfg(windows)]
    fs::write(path, format!("@echo off\r\nnode \"%~dp0{file}\" %*\r\n")).unwrap();
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(
            path,
            format!("#!/bin/sh\nexec node \"$(dirname \"$0\")/{file}\" \"$@\"\n"),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

impl Fixture {
    // 所有 npm 调用都进入临时目录下的替身；测试不读真实配置、不向全局目录写入。
    fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("aaw codehub ")
            .tempdir()
            .unwrap();
        let root = dir.path();
        let npm = root.join(if cfg!(windows) { "npm.cmd" } else { "npm" });
        shim(&npm, "npm.cjs");
        fs::write(root.join("npm.cjs"),r#"
const fs = require('node:fs');
const path = require('node:path');
const [op, ...args] = process.argv.slice(2);
const full = name => path.join(__dirname, name);
const exists = name => fs.existsSync(full(name));
if (process.env.CODEAGENT3_X_AUTH_TOKEN || process.env.CODEHUB_X_AUTH_TOKEN ||
    process.env.NPM_TOKEN || process.env.NODE_AUTH_TOKEN ||
    process.env.NPM_CONFIG_REGISTRY || !process.env.NPM_CONFIG_USERCONFIG ||
    !process.env.NPM_CONFIG_GLOBALCONFIG) process.exit(41);
fs.appendFileSync(full('calls'), JSON.stringify([op,...args])+'\n');
if (op === '--version') console.log('10.0.0');
else if (op === 'prefix') {
    console.log(__dirname);
    if (exists('extra-prefix')) console.log('unexpected second line');
} else if (op === 'install') {
    console.error('npm warn secret-test-token');
    if (exists('fail')) process.exit(42);
    if (exists('wait')) setTimeout(() => {}, 5000);
    else {
        if (!exists('skip')) fs.copyFileSync(full('shim'),full(process.platform === 'win32' ? 'codehub-cli.cmd' : 'bin/codehub-cli'));
        console.log('added 4 packages in 1s');
    }
} else process.exit(43);
"#).unwrap();
        fs::create_dir(root.join("bin")).unwrap();
        shim(&root.join("shim"), "cli.cjs");
        let bin = if cfg!(windows) {
            root.to_owned()
        } else {
            root.join("bin")
        };
        fs::write(
            bin.join("cli.cjs"),
            r#"console.log(process.argv[2] === '--version'
                ? 'codehub-cli version 2.4.1\r\ncommit: abcdef123456\r\nbuilt: 2026-12-25T01:20:00Z'
                : 'cached')"#,
        )
        .unwrap();
        let cache = root.join("data").join("codehub-cli-path.json");
        Self {
            dir,
            cache,
            tools: Tools {
                cli: None,
                node: locate("node"),
                npm: Some(npm),
            },
        }
    }

    async fn run(&self) -> (InstallResult, Vec<Progress>) {
        let events = RefCell::new(Vec::new());
        let result = install(&self.tools, Some(&self.cache), false, &|p| {
            events.borrow_mut().push(p)
        })
        .await;
        (result, events.into_inner())
    }

    fn calls(&self) -> String {
        fs::read_to_string(self.dir.path().join("calls")).unwrap_or_default()
    }
}

#[tokio::test]
async fn missing_prerequisites_never_start_an_install() {
    let mut fixture = Fixture::new();
    let node = fixture.tools.node.take();
    let (result, events) = fixture.run().await;
    assert_eq!(result.missing, ["node"]);
    assert_eq!(events.last().unwrap().stage, "missing-prerequisite");
    fixture.tools.npm = None;
    assert_eq!(fixture.run().await.0.missing, ["node", "npm"]);
    fixture.tools.node = node;
    assert_eq!(fixture.run().await.0.missing, ["npm"]);
    assert!(!fixture.calls().contains("install"));
    assert!(!fixture.cache.exists());
}

#[tokio::test]
async fn verifies_and_reuses_absolute_shim_without_path_refresh() {
    let mut fixture = Fixture::new();
    let (result, events) = fixture.run().await;
    assert!(result.installed, "{:?}", result.failure);
    assert_eq!(result.version.as_deref(), Some("2.4.1"));
    assert_eq!(
        events.iter().map(|p| p.stage).collect::<Vec<_>>(),
        ["checking", "installing", "installing", "verifying", "done"]
    );
    assert!(
        events
            .iter()
            .any(|p| p.output.as_deref() == Some("npm 已新增 4 个包"))
    );
    assert!(!serde_json::to_string(&events).unwrap().contains("secret"));
    let calls = fixture.calls();
    let expected = serde_json::json!([
        "install",
        "-g",
        "@codehub/codehub-cli",
        format!("--registry={REGISTRY}"),
        "--strict-ssl=false",
        "--no-audit",
        "--no-fund"
    ]);
    assert_eq!(
        calls
            .lines()
            .filter(|line| line.contains("install"))
            .collect::<Vec<_>>(),
        [expected.to_string()]
    );
    // npm 版本和全局路径探测不应携带安装专用的证书选项。
    assert_eq!(calls.matches("--strict-ssl").count(), 1);
    let cli = read_cli(&fixture.cache).unwrap();
    assert!(Path::new(&cli).is_absolute());
    let cmd = super::super::command(false, Some(&fixture.cache), &["user".into(), "view".into()])
        .unwrap();
    let response = super::super::execute(cmd, None, None, 10_000).await;
    assert_eq!(response.stdout.trim(), "cached");
    // 缓存丢失、全局 bin 不在 PATH 时，从 npm prefix 恢复，不能重复执行安装。
    fs::remove_file(&fixture.cache).unwrap();
    assert_eq!(fixture.run().await.0.version.as_deref(), Some("2.4.1"));
    assert_eq!(fixture.calls().matches("install").count(), 1);
    let calls = fixture.calls();
    fixture.tools.npm = None;
    assert_eq!(fixture.run().await.0.version.as_deref(), Some("2.4.1"));
    assert_eq!(calls, fixture.calls());
    fs::remove_file(cli).unwrap();
    assert!(read_cli(&fixture.cache).is_none());
}

#[test]
fn cli_version_uses_only_the_first_line() {
    for (output, expected) in [
        ("v2.4.1", "2.4.1"),
        (
            "codehub-cli version 3.10.7\ncommit: abc123\nbuilt: 2026-12-25",
            "3.10.7",
        ),
        (
            "codehub-cli version v4.0.2\r\ncommit: def456\r\nbuilt: 2026-12-26",
            "4.0.2",
        ),
    ] {
        let result = parse_cli_version(output).unwrap();
        assert!(result.installed);
        assert_eq!(result.version.as_deref(), Some(expected));
    }
    let internal =
        parse_cli_version("codehub-cli version dev\ncommit: abc\nbuilt: 2026.12.25").unwrap();
    assert!(internal.installed);
    assert_eq!(internal.version, None);
    assert!(parse_cli_version("unexpected output\nbuilt: 2026.12.25").is_none());
}

#[tokio::test]
async fn multiline_version_skips_npm() {
    let mut fixture = Fixture::new();
    let root = fixture.dir.path();
    let cli = if cfg!(windows) {
        root.join(SHIM)
    } else {
        root.join("bin").join(SHIM)
    };
    fs::copy(root.join("shim"), &cli).unwrap();
    fixture.tools.cli = Some(cli);
    let (result, _) = fixture.run().await;
    assert!(result.installed, "{:?}", result.failure);
    assert_eq!(result.version.as_deref(), Some("2.4.1"));
    assert!(fixture.calls().is_empty());
}

#[tokio::test]
async fn multiline_npm_prefix_is_rejected() {
    let fixture = Fixture::new();
    fs::write(fixture.dir.path().join("extra-prefix"), "").unwrap();
    let setup = Setup {
        tools: &fixture.tools,
        dir: tempfile::tempdir().unwrap(),
    };
    assert!(setup.global_cli().await.is_none());
}

#[tokio::test]
async fn installed_skips_npm_and_concurrent_calls_share_their_result() {
    let mut fixture = Fixture::new();
    fixture.tools.cli = fixture.tools.node.clone();
    assert!(fixture.run().await.0.installed);
    assert!(fixture.calls().is_empty());
    let jobs = Installs::default();
    let left = jobs.current();
    let right = jobs.current();
    assert!(Arc::ptr_eq(&left, &right));
    let (a, b) = tokio::join!(
        left.get_or_init(|| async { fixture.run().await.0 }),
        right.get_or_init(|| async { fixture.run().await.0 }),
    );
    assert!(std::ptr::eq(a, b));
    drop((left, right));
    assert!(jobs.current().get().is_none());
}

#[tokio::test]
async fn failure_verification_and_timeout_are_distinct_and_retryable() {
    let fixture = Fixture::new();
    let root = fixture.dir.path();
    fs::write(root.join("fail"), "").unwrap();
    let (out, events) = fixture.run().await;
    assert_eq!(out.failure, Some("install"));
    assert!(!serde_json::to_string(&events).unwrap().contains("secret"));
    fs::remove_file(root.join("fail")).unwrap();
    fs::write(root.join("skip"), "").unwrap();
    let (out, events) = fixture.run().await;
    assert_eq!(out.failure, Some("verify"));
    assert_eq!(events.last().unwrap().stage, "failed");
    assert!(!fixture.cache.exists());
    fs::write(root.join("wait"), "").unwrap();
    let setup = Setup {
        tools: &fixture.tools,
        dir: tempfile::tempdir().unwrap(),
    };
    assert_eq!(
        npm_install(&setup, &|_| {}, Duration::from_millis(200)).await,
        Err("timeout")
    );
}

#[test]
fn refuses_unexpected_saved_commands_and_untrusted_progress() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.cache.parent().unwrap()).unwrap();
    for name in [
        "codehub-cli.cmd",
        "../codehub-cli",
        fixture.tools.npm.as_ref().unwrap().to_str().unwrap(),
    ] {
        fs::write(&fixture.cache, serde_json::to_vec(name).unwrap()).unwrap();
        assert!(read_cli(&fixture.cache).is_none());
    }
    assert_eq!(npm_summary("npm warn token=not-for-the-ui"), None);
    assert_eq!(
        npm_summary("changed 7 packages, secret"),
        Some("npm 已更新 7 个包".into())
    );
}
