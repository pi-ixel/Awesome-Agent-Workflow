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
        (!value.is_empty() && value.bytes().all(|b| b.is_ascii_graphic())).then(|| value.to_owned())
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

fn from_file(raw: &[u8]) -> Option<Auth> {
    let file: serde_json::Value = serde_json::from_slice(raw).ok()?;
    let login = file.get("idaasOAuth")?;
    if login
        .get("xAuthExpires")
        .and_then(|value| value.as_i64())
        .is_some_and(|time| time <= chrono::Utc::now().timestamp_millis())
    {
        return None;
    }
    Some(Auth {
        token: token(login.get("xAuthToken")?.as_str()?)?,
        source: "codeagent",
    })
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
    let home = env::home_dir()?;
    let raw = tokio::fs::read(home.join(".cac").join(".credentials.json"))
        .await
        .ok()?;
    from_file(&raw)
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
    if !matches!(
        (parts.next(), parts.next()),
        (Some("user" | "project"), Some("view"))
            | (Some("mr" | "cr"), Some("list" | "view" | "changes"))
            | (
                Some("review"),
                Some("list" | "create" | "reply" | "resolve" | "unresolve")
            )
    ) {
        return Err("不支持的 CodeHub 命令".into());
    }
    let mut has_format = false;
    while let Some(arg) = parts.next() {
        match arg {
            "--personal" => {}
            "--format" | "-p" | "--state" | "--limit" | "--order-by" | "--sort" | "--scope"
            | "--view" | "--source" | "--body" | "--path" | "--line" | "--side" | "--severity"
            | "--discussion" => {
                has_format |= arg == "--format";
                let value = parts.next().ok_or("CodeHub 命令缺少参数")?;
                if value.starts_with("-H") || value == "--host" || value.starts_with("--host=") {
                    return Err("无效的 CodeHub 站点".into());
                }
            }
            _ if arg.starts_with('-') => return Err("不支持的 CodeHub 参数".into()),
            _ => {}
        }
    }
    if !has_format {
        args.extend(["--format".into(), "json".into()]);
    }
    Ok(args)
}

#[cfg(windows)]
fn windows_command(program: &str, args: &[String]) -> Result<Command, String> {
    use crate::acp_process::{SpawnTarget, resolve_windows_program, windows_program_args};
    // cmd 无法无损转发含换行、双引号等字符的批注。只从 npm 启动器读取入口路径，
    // 直接把原始参数传给 Node，绝不将正文拼成 shell 命令。
    if args.iter().any(|s| s.contains(['\r', '\n', '"', '%', '!'])) {
        if let SpawnTarget::CmdScript { script, .. } = resolve_windows_program(program) {
            let error = "无法识别 CodeHub npm 启动器，无法安全传递批注，请安装标准 npm 版本。";
            let shim = std::fs::read_to_string(&script).map_err(|_| error)?;
            let re = regex::Regex::new(r#"(?i)"%(?:dp0%|~dp0)[\\/]*([^"\r\n%]+)"\s+%\*"#).unwrap();
            let entry = re
                .captures(&shim)
                .and_then(|c| c.get(1))
                .ok_or(error)?
                .as_str();
            let base = Path::new(&script).parent().ok_or(error)?;
            let path = base.join(entry);
            if !path.is_file() {
                return Err(error.into());
            }
            let node = base.join("node.exe");
            let mut command = Command::new(if node.is_file() {
                node
            } else {
                "node.exe".into()
            });
            command.arg(path).args(args);
            return Ok(command);
        }
    }
    let (program, args, tail) = windows_program_args(program, args.to_vec())?;
    let mut cmd = Command::new(program);
    cmd.args(args);
    if let Some(tail) = tail {
        cmd.raw_arg(tail);
    }
    Ok(cmd)
}

fn command(mock: bool, args: &[String]) -> Result<Command, String> {
    #[cfg(windows)]
    {
        let mut cmd = windows_command(
            if mock {
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    r"\..\scripts\codehub-mock\codehub-cli.cmd"
                )
            } else {
                "codehub-cli"
            },
            args,
        )?;
        cmd.creation_flags(0x08000000);
        Ok(cmd)
    }
    #[cfg(not(windows))]
    {
        let mut cmd = if mock {
            let mut node = Command::new("node");
            node.arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../scripts/codehub-mock/cli.mjs"
            ));
            node
        } else {
            Command::new("codehub-cli")
        };
        cmd.args(args);
        Ok(cmd)
    }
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
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<CodehubRunResult, String> {
    let args = prepare(args)?;
    let cmd = command(is_mock(), &args)?;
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
    fn codehub_limits_commands_and_adds_json_once() {
        assert!(prepare(args(&["auth", "login"])).is_err());
        assert!(prepare(args(&["mr", "view", "1", "--host", "open"])).is_err());
        let original = args(&["user", "view", "--format", "json"]);
        assert_eq!(prepare(original.clone()).unwrap(), original);
        let body = args(&["review", "reply", "9", "--body", "--format"]);
        assert!(
            prepare(body)
                .unwrap()
                .ends_with(&args(&["--format", "json"]))
        );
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
        let mut cmd = command(true, &prepare(args(values)).unwrap()).unwrap();
        cmd.env("AAW_CODEHUB_MOCK_DIR", dir)
            .env_remove("AAW_CODEHUB_MOCK_FAIL");
        let result = execute(cmd, None, Some(dir), 10000).await;
        assert!(result.ok, "{}", result.stderr);
        serde_json::from_str(&result.stdout).unwrap()
    }

    #[tokio::test]
    async fn codehub_mock_cli_create_reply_reopen() {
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
        let body = "建议 \"保留\" 100% & <换行> !\n\n<!-- aaw-review:abc -->";
        let mut base = vec!["-H", "open", "review", "create", "1832", "-p", "cloud/sdk"];
        let created = mock(
            dir,
            &[
                &base[..],
                &[
                    "--body",
                    body,
                    "--path",
                    "src/review.ts",
                    "--line",
                    "41",
                    "--side",
                    "old",
                ],
            ]
            .concat(),
        )
        .await;
        let id = created["thread"]["id"].as_str().unwrap();
        base[3] = "reply";
        mock(
            dir,
            &[
                &base[..],
                &["--discussion", id, "--body", "已处理 & 再检查"],
            ]
            .concat(),
        )
        .await;
        for action in ["resolve", "unresolve"] {
            base[3] = action;
            mock(dir, &[&base[..], &["--discussion", id]].concat()).await;
            base[3] = "list";
            let threads = mock(
                dir,
                &[&base[..], &["--source", "all", "--limit", "100"]].concat(),
            )
            .await;
            let thread = &threads["discussions"][1];
            assert_eq!(thread["resolved"], action == "resolve");
            assert_eq!(thread["notes"][0]["body"], body);
            assert_eq!(thread["notes"][1]["body"], "已处理 & 再检查");
        }
    }
}
