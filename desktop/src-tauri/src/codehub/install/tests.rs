use super::*;
use std::{cell::RefCell, fs};

struct Fixture {
    dir: tempfile::TempDir,
    cache: PathBuf,
    tools: Tools,
    logs: Mutex<Vec<crate::diagnostics::Input>>,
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
    if (exists('fail')) {
        console.log('npm ERR! code ENOTFOUND');
        console.error('npm error code EACCES');
        console.error('npm error path ' + __dirname);
        console.error('npm error request to https://private.invalid/secret failed');
        process.exitCode = 42;
        return;
    }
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
            logs: Mutex::default(),
            tools: Tools {
                cli: None,
                node: locate("node"),
                npm: Some(npm),
            },
        }
    }

    async fn run(&self) -> (InstallResult, Vec<Progress>) {
        let events = RefCell::new(Vec::new());
        let write = |level: &str, channel: &str, message: &str, context| {
            self.logs.lock().unwrap().push(crate::diagnostics::Input {
                level: level.into(),
                channel: channel.into(),
                message: message.into(),
                context,
            });
        };
        let result = install(
            &self.tools,
            Some(&self.cache),
            false,
            &|p| events.borrow_mut().push(p),
            &InstallLog::new(&write),
        )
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
    let logs = fixture.logs.lock().unwrap();
    assert!(logs.iter().all(|entry| entry.context["stage"] != "install"));
    assert_eq!(logs.last().unwrap().context["missing"], json!(["npm"]));
    assert_eq!(logs.last().unwrap().level, "warn");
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
    let logs = fixture.logs.lock().unwrap();
    let sources: Vec<_> = logs
        .iter()
        .filter_map(|entry| entry.context["source"].as_str())
        .collect();
    assert_eq!(sources, ["npm", "global", "cache"]);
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
    let logs = fixture.logs.lock().unwrap();
    assert!(logs.iter().any(|row| row.context["source"] == "local"));
    assert!(logs.iter().all(|row| row.context["stage"] != "install"));
}

#[tokio::test]
async fn missing_npm_does_not_hide_existing_cli_failure() {
    let mut fixture = Fixture::new();
    let root = fixture.dir.path();
    fs::write(root.join("fail.cjs"), "process.exit(17)").unwrap();
    let cli = root.join(SHIM);
    shim(&cli, "fail.cjs");
    fixture.tools.cli = Some(cli);
    fixture.tools.npm = None;
    assert_eq!(fixture.run().await.0.missing, ["npm"]);
    let logs = fixture.logs.lock().unwrap();
    assert!(
        logs.iter()
            .any(|row| row.context["stage"] == "verify" && row.context["exitCode"] == 17)
    );
    assert!(
        logs.iter()
            .any(|row| row.context["npmError"]["reason"] == "not-found")
    );
    assert!(fixture.calls().is_empty());
}

#[tokio::test]
async fn cache_write_failure_records_os_error_without_path() {
    let mut fixture = Fixture::new();
    fixture.cache = fixture.dir.path().join("npm.cjs").join("cache");
    assert_eq!(fixture.run().await.0.failure, Some("persist"));
    let logs = fixture.logs.lock().unwrap();
    let error = logs.last().unwrap();
    assert_eq!(error.context["reason"], "cache-write");
    assert!(error.context["osCode"].is_number());
    assert!(!error.context.to_string().contains("npm.cjs"));
}

#[tokio::test]
async fn multiline_npm_prefix_is_rejected() {
    let fixture = Fixture::new();
    fs::write(fixture.dir.path().join("extra-prefix"), "").unwrap();
    let setup = Setup {
        tools: &fixture.tools,
        dir: tempfile::tempdir().unwrap(),
    };
    assert!(matches!(
        setup.global_cli().await,
        Err(ProbeFailure::InvalidOutput)
    ));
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
    assert_eq!(
        fixture.logs.lock().unwrap().last().unwrap().context["reason"],
        "cli-not-found"
    );
    assert!(!fixture.cache.exists());
    fs::write(root.join("wait"), "").unwrap();
    let setup = Setup {
        tools: &fixture.tools,
        dir: tempfile::tempdir().unwrap(),
    };
    let failure = npm_install(&setup, &|_| {}, Duration::from_millis(200))
        .await
        .unwrap_err();
    assert_eq!(failure.kind, "timeout");
    assert_eq!(failure.fields["reason"], "install-timeout");
}

#[tokio::test]
async fn diagnostics_correlate_each_install_and_retry_without_raw_output() {
    let fixture = Fixture::new();
    let flag = fixture.dir.path().join("fail");
    fs::write(&flag, "").unwrap();
    assert_eq!(fixture.run().await.0.failure, Some("install"));
    fs::remove_file(flag).unwrap();
    assert!(fixture.run().await.0.installed);
    let logs = fixture.logs.lock().unwrap();
    let mut attempts = logs.chunk_by(|a, b| a.context["operationId"] == b.context["operationId"]);
    let failed = attempts.next().unwrap();
    let retry = attempts.next().unwrap();
    assert!(attempts.next().is_none());
    for attempt in [failed, retry] {
        assert!(
            attempt[0].context["operationId"]
                .as_str()
                .unwrap()
                .starts_with("codehub-install-")
        );
        assert_eq!(attempt[0].context["stage"], "checking");
        let stage = |name: &str| {
            &attempt
                .iter()
                .find(|row| row.context["stage"] == name)
                .unwrap()
                .context
        };
        assert_eq!(stage("environment")["npmVersion"], "10.0.0");
        assert!(stage("environment")["nodeVersion"].is_string());
        assert_eq!(stage("install")["strictSsl"], false);
        assert_eq!(stage("install")["timeoutMs"], 300_000);
        assert!(
            attempt
                .iter()
                .all(|row| row.channel == "codehub-install" && row.context["durationMs"].is_u64())
        );
    }
    let error = failed.last().unwrap();
    assert_eq!(error.level, "error");
    assert!(error.message.contains("EACCES"));
    assert_eq!(error.context["stage"], "install");
    assert_eq!(error.context["exitCode"], 42);
    assert_eq!(error.context["npmCode"], "EACCES");
    assert_eq!(error.context["category"], "文件权限");
    assert!(error.context["npmDurationMs"].is_number());
    assert!(
        retry
            .iter()
            .any(|row| row.context["stage"] == "verify" && row.context["source"] == "npm")
    );
    assert_eq!(retry.last().unwrap().context["cliVersion"], "2.4.1");
    assert_eq!(retry.last().unwrap().context["stage"], "done");
    let written = serde_json::to_string(&*logs).unwrap();
    for secret in [
        "secret",
        "private.invalid",
        "aaw codehub ",
        REGISTRY,
        "abcdef123456",
    ] {
        assert!(!written.contains(secret));
    }
}

#[test]
fn npm_diagnostics_only_accept_known_error_codes() {
    for (line, code) in [
        ("npm ERR! code ENOTFOUND", "ENOTFOUND"),
        (
            "npm error code SELF_SIGNED_CERT_IN_CHAIN",
            "SELF_SIGNED_CERT_IN_CHAIN",
        ),
        ("npm error code ETIMEDOUT\r\n", "ETIMEDOUT"),
        ("npm error code E403", "E403"),
    ] {
        assert_eq!(npm_issue(line).unwrap().0, code);
    }
    for line in [
        "npm error code NPM_TOKEN",
        "npm warn code EPERM",
        "npm error code E403-secret",
        "npm error https://private.invalid",
    ] {
        assert!(npm_issue(line).is_none());
    }
    assert_eq!(
        numeric_version("v20.1.2+private").as_deref(),
        Some("20.1.2")
    );
    assert!(numeric_version("private-version").is_none());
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
