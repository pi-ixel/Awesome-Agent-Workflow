use serde::Serialize;
use std::{
    env,
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::process::Command;

#[derive(Serialize)]
pub struct CodehubAuthStatus {
    configured: bool,
    masked: Option<&'static str>,
    source: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodehubRunResult {
    ok: bool,
    code: i32,
    stdout: String,
    stderr: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<&'static str>,
    duration_ms: u128,
}

struct Auth {
    token: String,
    source: &'static str,
}

fn token(value: &str) -> Option<String> {
    #[cfg(windows)]
    return Some(
        crate::codeagent_credit::codeagent_token_header(value)?
            .to_str()
            .ok()?
            .to_owned(),
    );
    #[cfg(not(windows))]
    {
        let value = value.trim();
        // 跨平台迁移的 DPAPI 密文不能作为明文凭证转交 CLI。
        (!value.is_empty()
            && !value.starts_with("AQAAANCMnd8BFdER")
            && value.bytes().all(|b| b.is_ascii_graphic()))
        .then(|| value.to_owned())
    }
}

fn from_env(codehub: Option<String>, codeagent: Option<String>) -> Option<Auth> {
    [codehub, codeagent]
        .into_iter()
        .flatten()
        .find_map(|v| token(&v))
        .map(|token| Auth {
            token,
            source: "env",
        })
}

fn is_production(record: &serde_json::Value) -> bool {
    // 与企业市场保持一致，旧版 CodeAgent 可能未标记环境。
    record.get("env").is_none_or(|value| {
        value.is_null()
            || value.as_str().is_some_and(|name| {
                let name = name.trim();
                name.eq_ignore_ascii_case("prod") || name.eq_ignore_ascii_case("production")
            })
    })
}

fn from_file(raw: &[u8]) -> Option<Auth> {
    let file: serde_json::Value = serde_json::from_slice(raw).ok()?;
    if !is_production(&file) {
        return None;
    }
    let now = chrono::Utc::now().timestamp_millis();
    [
        ("devUCOAuth", "accessToken", "expiresAt"),
        ("idaasOAuth", "xAuthToken", "xAuthExpires"),
    ]
    .into_iter()
    .find_map(|(source, field, expiry)| {
        let login = file.get(source)?;
        if !is_production(login) {
            return None;
        }
        if let Some(time) = login.get(expiry).filter(|value| !value.is_null())
            && time.as_i64()? <= now
        {
            return None;
        }
        Some(Auth {
            token: token(login.get(field)?.as_str()?)?,
            source: "codeagent",
        })
    })
}

async fn codeagent_auth(home: &Path) -> Option<Auth> {
    use tokio::io::AsyncReadExt;

    const MAX_FILE_BYTES: u64 = 256 * 1024;
    let root = crate::codeagent_config::root(home).ok()?;
    // 仅当标准文件不存在时兼容无点文件名，避免使用另一份旧登录态。
    let file = match tokio::fs::File::open(root.join(".credentials.json")).await {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            tokio::fs::File::open(root.join("credentials.json"))
                .await
                .ok()?
        }
        result => result.ok()?,
    };
    let mut raw = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut raw)
        .await
        .ok()?;
    if raw.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    from_file(&raw)
}

fn is_mock() -> bool {
    cfg!(debug_assertions) && env::var_os("AAW_CODEHUB_MOCK_DIR").is_some()
}

async fn auth() -> Option<Auth> {
    if is_mock() {
        return None;
    }
    if let Some(value) = from_env(
        env::var("CODEHUB_X_AUTH_TOKEN").ok(),
        env::var("CODEAGENT3_X_AUTH_TOKEN").ok(),
    ) {
        return Some(value);
    }
    codeagent_auth(&env::home_dir()?).await
}

fn status(auth: Option<&Auth>) -> CodehubAuthStatus {
    CodehubAuthStatus {
        configured: auth.is_some(),
        masked: auth.map(|_| "********"),
        source: auth.map(|a| a.source),
    }
}

#[tauri::command]
pub async fn codehub_auth_status() -> CodehubAuthStatus {
    status(auth().await.as_ref())
}

// 只允许代码审查所需的子命令，避免宿主成为通用 CLI 入口。
fn prepare(mut args: Vec<String>) -> Result<Vec<String>, String> {
    let mut parts = args.iter().map(String::as_str);
    // 子进程携带登录凭据，只允许工作台使用的两个预置站点。
    if args.first().is_some_and(|s| s == "-H") {
        parts.next();
        if !matches!(parts.next(), Some("yellow" | "open")) {
            return Err("无效的 CodeHub 站点".into());
        }
    }

    // 查询只接收对应的只读选项。唯一的写操作要求显式站点和完整的行级位置。
    let options: &[&str] = match (parts.next(), parts.next()) {
        (Some("review"), Some("create")) if args[0] == "-H" => {
            issue::validate(parts.by_ref())?;
            &[]
        }
        (Some("user"), Some("view")) => &[],
        (Some("project"), Some("view")) => {
            if !parts
                .next()
                .is_some_and(|path| !path.is_empty() && !path.starts_with('-'))
            {
                return Err("无效的 CodeHub 项目".into());
            }
            &["--view"]
        }
        (Some("mr" | "cr"), Some("list")) => &[
            "--personal",
            "-p",
            "--state",
            "--limit",
            "--order-by",
            "--sort",
            "--scope",
        ],
        (Some(area @ ("mr" | "cr")), Some("view" | "changes"))
        | (Some(area @ "review"), Some("list")) => {
            if !parts
                .next()
                .is_some_and(|id| id.parse::<u64>().is_ok_and(|n| n > 0))
            {
                return Err("无效的 CodeHub 请求编号".into());
            }
            if area == "review" {
                &["-p", "--limit", "--source"]
            } else {
                &["-p"]
            }
        }
        _ => return Err("不支持的 CodeHub 命令".into()),
    };
    let mut has_format = false;
    while let Some(arg) = parts.next() {
        if arg == "--format" {
            if has_format || parts.next() != Some("json") {
                return Err("无效的 CodeHub 输出格式".into());
            }
            has_format = true;
        } else if !options.contains(&arg) {
            return Err("不支持的 CodeHub 参数".into());
        } else if arg != "--personal"
            && !parts
                .next()
                .is_some_and(|value| !value.is_empty() && !value.starts_with('-'))
        {
            return Err("CodeHub 命令缺少参数".into());
        }
    }
    if !has_format {
        args.extend(["--format".into(), "json".into()]);
    }
    Ok(args)
}

mod install;
mod issue;

// 读请求和安装探测共用同一个启动器，Windows 批处理参数只在此处转义。
fn program_command(program: &str, args: &[String]) -> Result<Command, String> {
    #[cfg(windows)]
    {
        if issue::is_create(args)
            && let Some(cmd) = issue::npm_command(program, args)?
        {
            return Ok(cmd);
        }
        let (program, args, tail) =
            crate::acp_process::windows_program_args(program, args.to_vec())?;
        let mut cmd = Command::new(program);
        cmd.args(args);
        if let Some(tail) = tail {
            cmd.raw_arg(tail);
        }
        cmd.creation_flags(0x08000000);
        Ok(cmd)
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new(program);
        cmd.args(args);
        Ok(cmd)
    }
}

fn command(mock: bool, cache: Option<&Path>, args: &[String]) -> Result<Command, String> {
    if mock {
        #[cfg(windows)]
        if !issue::is_create(args) {
            return program_command(
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    r"\..\scripts\codehub-mock\codehub-cli.cmd"
                ),
                args,
            );
        }
        let mut cmd = Command::new("node");
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/codehub-mock/cli.mjs"
        ))
        .args(args);
        return Ok(cmd);
    }
    install::query(cache, args)
}

fn cli_cache(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    Some(
        app.path()
            .app_local_data_dir()
            .ok()?
            .join("codehub-cli-path.json"),
    )
}

#[tauri::command]
pub async fn codehub_install(app: tauri::AppHandle) -> install::InstallResult {
    install::run(app).await
}

#[cfg(windows)]
struct Job(usize);

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        // 句柄由 assign_kill_on_close_job 转移给本对象，退出和超时都要关闭。
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0 as _);
        }
    }
}

async fn execute(
    mut cmd: Command,
    auth: Option<&Auth>,
    cwd: Option<&Path>,
    timeout_ms: u64,
) -> CodehubRunResult {
    let now = Instant::now();
    let fail = |failure, stderr| CodehubRunResult {
        ok: false,
        code: -1,
        stdout: String::new(),
        stderr,
        failure: Some(failure),
        duration_ms: now.elapsed().as_millis(),
    };
    cmd.env_remove("CODEAGENT3_X_AUTH_TOKEN")
        .env_remove("CODEHUB_X_AUTH_TOKEN");
    if let Some(a) = auth {
        cmd.env("CODEHUB_X_AUTH_TOKEN", &a.token);
    }
    if let Some(path) = cwd {
        cmd.current_dir(path);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = match cmd.spawn() {
        Ok(child) => child,
        // Windows 的 npm 启动器还会调用 cmd 或 Node，缺少它们不能判为缺少 CLI。
        Err(e)
            if e.kind() == std::io::ErrorKind::NotFound
                && Path::new(cmd.as_std().get_program()).file_stem()
                    == Some("codehub-cli".as_ref())
                && cwd.is_none_or(Path::is_dir) =>
        {
            return fail("missing", "未找到 codehub-cli，请检查安装和 PATH。".into());
        }
        Err(e) => return fail("spawn", format!("无法启动 codehub-cli（{e}）")),
    };
    #[cfg(windows)]
    let _job = child
        .id()
        .and_then(crate::acp_process::assign_kill_on_close_job)
        .map(Job);
    let output =
        match tokio::time::timeout(Duration::from_millis(timeout_ms), child.wait_with_output())
            .await
        {
            Err(_) => return fail("timeout", "CodeHub 请求超时，请稍后重试。".into()),
            Ok(Err(e)) => return fail("spawn", format!("读取 CodeHub 输出失败（{e}）")),
            Ok(Ok(output)) => output,
        };
    let clean = |bytes: &[u8]| {
        let text = String::from_utf8_lossy(bytes);
        if let Some(a) = auth {
            text.replace(&a.token, "********")
        } else {
            text.into_owned()
        }
    };
    CodehubRunResult {
        ok: output.status.success(),
        code: output.status.code().unwrap_or(-1),
        stdout: clean(&output.stdout),
        stderr: clean(&output.stderr),
        failure: None,
        duration_ms: now.elapsed().as_millis(),
    }
}

#[tauri::command]
pub async fn codehub_run(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<CodehubRunResult, String> {
    let args = prepare(args)?;
    if issue::is_create(&args) && (webview.label() != "main" || cwd.is_some()) {
        return Err("只能从主工作台提交 Issue，且不能指定工作目录。".into());
    }
    let cmd = command(is_mock(), cli_cache(&app).as_deref(), &args)?;
    Ok(execute(
        cmd,
        auth().await.as_ref(),
        cwd.as_deref().map(Path::new),
        timeout_ms.unwrap_or(30_000),
    )
    .await)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn codehub_auth_priority_and_mask() {
        let auth = from_env(Some("first-token".into()), Some("second-token".into())).unwrap();
        assert_eq!(auth.token, "first-token");
        assert_eq!(
            from_env(Some(" ".into()), Some("second-token".into()))
                .unwrap()
                .token,
            "second-token"
        );
        assert!(from_file(br#"{"idaasOAuth":{"accessToken":"other"}}"#).is_none());
        assert!(
            from_file(br#"{"idaasOAuth":{"xAuthToken":"expired","xAuthExpires":1}}"#).is_none()
        );
        let file = from_file(br#"{"idaasOAuth":{"xAuthToken":"from-file"}}"#).unwrap();
        let wire = serde_json::to_value(status(Some(&file))).unwrap();
        assert_eq!(wire["source"], "codeagent");
        assert!(!wire.to_string().contains(&file.token));
        assert!(!status(None).configured);
    }

    #[test]
    fn codehub_prefers_valid_production_devuc_and_falls_back_to_idaas() {
        let mut file = serde_json::json!({
            "env": "production",
            "devUCOAuth": {"accessToken": "first", "expiresAt": 4102444800000_i64, "env": "PROD"},
            "idaasOAuth": {"xAuthToken": "second", "xAuthExpires": 4102444800000_i64}
        });
        let read = |value: &serde_json::Value| from_file(value.to_string().as_bytes());
        assert_eq!(read(&file).unwrap().token, "first");
        for invalid in [
            serde_json::json!({"accessToken":"wrong-env", "env":"test"}),
            serde_json::json!({"accessToken":"expired", "expiresAt":1}),
            serde_json::json!({"accessToken":"invalid-expiry", "expiresAt":"invalid"}),
            serde_json::json!({"accessToken":"AQAAANCMnd8BFdER!"}),
        ] {
            file["devUCOAuth"] = invalid;
            assert_eq!(read(&file).unwrap().token, "second");
        }
        file["idaasOAuth"]["env"] = "beta".into();
        assert!(read(&file).is_none());
        file["idaasOAuth"]["env"] = "prod".into();
        file["env"] = "test".into();
        assert!(read(&file).is_none());
    }

    #[tokio::test]
    async fn codehub_reads_devuc_only_login_without_shell_environment() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join(".cac");
        tokio::fs::create_dir(&folder).await.unwrap();
        assert!(codeagent_auth(home.path()).await.is_none());
        tokio::fs::write(
            folder.join("credentials.json"),
            br#"{"idaasOAuth":{"xAuthToken":"legacy"}}"#,
        )
        .await
        .unwrap();
        assert_eq!(codeagent_auth(home.path()).await.unwrap().token, "legacy");
        let current = folder.join(".credentials.json");
        tokio::fs::write(&current, br#"{"devUCOAuth":{"accessToken":"current"}}"#)
            .await
            .unwrap();
        assert_eq!(codeagent_auth(home.path()).await.unwrap().token, "current");
        tokio::fs::write(
            &current,
            br#"{"env":"test","devUCOAuth":{"accessToken":"wrong"}}"#,
        )
        .await
        .unwrap();
        assert!(codeagent_auth(home.path()).await.is_none());
    }

    #[test]
    fn codehub_limits_commands_and_adds_json_once() {
        assert!(prepare(args(&["auth", "login"])).is_err());
        assert!(prepare(args(&["mr", "view", "1", "--host", "open"])).is_err());
        let original = args(&["user", "view", "--format", "json"]);
        assert_eq!(prepare(original.clone()).unwrap(), original);

        assert_eq!(prepare(args(&["user", "view"])).unwrap(), original);
        assert!(prepare(args(&["user", "view", "--format", "text"])).is_err());
        assert!(prepare(args(&["project", "view", "cloud/sdk", "--view", "simple"])).is_ok());
        for kind in ["mr", "cr"] {
            for action in ["view", "changes"] {
                assert!(prepare(args(&[kind, action, "1832", "-p", "cloud/sdk"])).is_ok());
            }
        }
    }

    #[test]
    fn codehub_rejects_incomplete_or_unsupported_review_writes_before_spawn() {
        for action in ["create", "reply", "resolve", "unresolve"] {
            let write = args(&["-H", "open", "review", action, "1832", "-p", "cloud/sdk"]);
            assert!(prepare(write).is_err(), "意外放行了 {action}");
        }
        for flag in [
            "--body",
            "--discussion",
            "--path",
            "--line",
            "--side",
            "--severity",
        ] {
            let query = args(&["review", "list", "1832", "-p", "cloud/sdk", flag, "x"]);
            assert!(prepare(query).is_err(), "意外放行了 {flag}");
        }
        let extra = args(&["review", "list", "1832", "-p", "cloud/sdk", "reply"]);
        assert!(prepare(extra).is_err());
        assert!(prepare(args(&["review", "list", "1832", "-p", "--body"])).is_err());
    }

    #[test]
    fn codehub_accepts_only_one_known_site() {
        for site in ["yellow", "open"] {
            assert!(prepare(args(&["-H", site, "mr", "list"])).is_ok());
        }
        assert!(prepare(args(&["-H", "https://example.invalid", "mr", "list"])).is_err());
        assert!(prepare(args(&["-H", "open", "-H", "yellow", "mr", "list"])).is_err());
        assert!(prepare(args(&["-H", "open", "mr", "list", "-H", "yellow"])).is_err());
        assert!(prepare(args(&["-H", "open", "mr", "list", "-p", "-H", "yellow"])).is_err());
    }

    #[tokio::test]
    async fn codehub_missing_is_specific_to_the_cli() {
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("codehub-cli");
        let missing = execute(Command::new(&cli), None, None, 1000).await;
        assert_eq!(missing.failure, Some("missing"));
        assert!(!missing.ok);
        let launcher = Command::new(dir.path().join("node.exe"));
        assert_eq!(
            execute(launcher, None, None, 1000).await.failure,
            Some("spawn")
        );
        let bad_cwd = dir.path().join("missing-workspace");
        let result = execute(Command::new(&cli), None, Some(&bad_cwd), 1000).await;
        assert_eq!(result.failure, Some("spawn"));
    }

    #[tokio::test]
    async fn codehub_process_timeout_and_redaction() {
        let mut cmd = Command::new("node");
        cmd.args(["-e", "setTimeout(()=>{},10000)"]);
        assert_eq!(execute(cmd, None, None, 50).await.failure, Some("timeout"));
        let dir = tempfile::tempdir().unwrap();
        let auth = from_env(Some("fake-test-only".into()), None).unwrap();
        let mut cmd = Command::new("node");
        cmd.args(["-e","const token=process.env.CODEHUB_X_AUTH_TOKEN; console.log(token); console.error(token); if(process.env.CODEAGENT3_X_AUTH_TOKEN||process.argv.includes(token))process.exit(1)"]);
        let result = execute(cmd, Some(&auth), Some(dir.path()), 5000).await;
        assert!(result.ok);
        assert_eq!(result.stdout.trim(), "********");
        assert_eq!(result.stderr.trim(), "********");
    }

    async fn mock(dir: &Path, values: &[&str]) -> serde_json::Value {
        let mut cmd = command(true, None, &prepare(args(values)).unwrap()).unwrap();
        cmd.env("AAW_CODEHUB_MOCK_DIR", dir)
            .env_remove("AAW_CODEHUB_MOCK_FAIL");
        let result = execute(cmd, None, Some(dir), 10000).await;
        assert!(result.ok, "{}", result.stderr);
        serde_json::from_str(&result.stdout).unwrap()
    }

    #[tokio::test]
    async fn codehub_mock_preserves_issue_body_and_old_position() {
        let temp = tempfile::tempdir().unwrap();
        let body = "- 检查 \"超时\"\r\n- 95% ! & | < > ^\n第二行";
        let target = ["1832", "-p", "cloud/sdk"];
        let write = [
            &["-H", "open", "review", "create"][..],
            &target,
            &[
                "--body",
                body,
                "--path",
                "docs/guide.md",
                "--line",
                "1",
                "--side",
                "old",
            ],
        ]
        .concat();
        mock(temp.path(), &write).await;
        let read = [
            &["-H", "open", "review", "list"][..],
            &target,
            &["--source", "all", "--limit", "100"],
        ]
        .concat();
        let result = mock(temp.path(), &read).await;
        let thread = &result["discussions"][1];
        assert_eq!(thread["path"], "docs/guide.md");
        assert_eq!(thread["side"], "old");
        assert_eq!(thread["line"], 1);
        assert_eq!(thread["notes"][0]["body"], body);
    }

    #[tokio::test]
    async fn codehub_mock_cli_reads_inbox_and_discussion() {
        let temp = tempfile::Builder::new()
            .prefix("aaw codehub ")
            .tempdir()
            .unwrap();
        let dir = temp.path();
        let list = mock(
            dir,
            &[
                "-H",
                "open",
                "cr",
                "list",
                "--personal",
                "--state",
                "all",
                "--limit",
                "50",
                "--order-by",
                "updated_at",
                "--sort",
                "desc",
                "--scope",
                "need_my_review",
            ],
        )
        .await;
        assert_eq!(list["data"]["items"][0]["iid"], 1832);

        let threads = mock(
            dir,
            &[
                "-H",
                "open",
                "review",
                "list",
                "1832",
                "-p",
                "cloud/sdk",
                "--source",
                "all",
                "--limit",
                "100",
            ],
        )
        .await;
        let notes = threads["discussions"][0]["notes"].as_array().unwrap();
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0]["position"]["new_path"], "src/review.ts");
        assert_eq!(notes[0]["position"]["new_line"], 41);
        assert_eq!(notes[0]["body"], "切换项目时也需要清理旧状态吗？");
        assert_eq!(notes[1]["body"], "需要，已补充重置逻辑。");
        assert!(std::fs::read_dir(dir).unwrap().next().is_none());
    }
}
