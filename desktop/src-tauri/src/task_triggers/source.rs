//! 读一次来源：请求接口、运行命令或脚本、列出文件夹，都整理成同样的条目。
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt};

use super::mailbox::{brief, decode};
use super::store::Item;

const RUN_TIMEOUT: Duration = Duration::from_secs(60);
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
pub const OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const ITEM_LIMIT: usize = 1_000;
/// 还没写完的临时文件，等它改成正式名字再算。
const PARTIAL: [&str; 5] = ["crdownload", "part", "partial", "download", "tmp"];

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    Http { url: String, key: String, minutes: u64 },
    Command { command: String, key: String, minutes: u64 },
    Folder { folder: String, pattern: String },
    Call { name: String },
    /// minutes 为 0 时一直运行。
    Script { script: String, minutes: u64 },
}

/// 读一次要用到的环境。
pub struct Scope<'a> {
    /// 命令和脚本在任务的项目目录里运行。
    pub cwd: &'a str,
    pub header: Option<&'a str>,
    /// 脚本落成文件再运行，出错时能指到行号。
    pub script_file: PathBuf,
}

pub async fn read(source: &Source, scope: &Scope<'_>) -> Result<Vec<Item>, String> {
    match source {
        Source::Http { url, key, .. } => parse_items(&request(url, scope.header).await?, key),
        Source::Command { command, key, .. } => {
            let output = run(shell(command, scope.cwd)).await?;
            parse_items(&output, key)
        }
        Source::Script { script, .. } => {
            let output = run(script_command(script, scope)?).await?;
            parse_items(&output, "id")
        }
        Source::Folder { folder, pattern } => {
            let (folder, pattern) = (PathBuf::from(folder), pattern.clone());
            tokio::task::spawn_blocking(move || list_files(&folder, &pattern))
                .await
                .map_err(|error| error.to_string())?
                .map(|files| files.into_iter().map(|file| file.item).collect())
        }
        Source::Call { .. } => Ok(vec![]),
    }
}

async fn request(url: &str, header: Option<&str>) -> Result<String, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            // 请求头里可能有令牌，不跟着跳到别的主机。
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                let is_same = attempt.previous().last().is_some_and(|from| {
                    from.host_str() == attempt.url().host_str() && from.scheme() == attempt.url().scheme()
                });
                if is_same && attempt.previous().len() < 5 { attempt.follow() } else { attempt.stop() }
            }))
            .build()
            .unwrap_or_default()
    });
    let mut builder = client.get(url).header("Accept", "application/json");
    for line in header.unwrap_or_default().lines().filter(|line| !line.trim().is_empty()) {
        let (name, value) = line.split_once(':').ok_or("请求头要写成“名称: 值”")?;
        builder = builder.header(name.trim(), value.trim());
    }
    let mut response = builder.send().await.map_err(|error| {
        let reason = if error.is_timeout() {
            "超时"
        } else if error.is_connect() {
            "连接不上"
        } else {
            "没有成功"
        };
        // 错误原文可能带完整地址，地址参数里也可能有令牌。
        format!("请求{reason}：{}", host_of(url))
    })?;
    if !response.status().is_success() {
        return Err(format!("{} 返回 {}", host_of(url), response.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取返回内容时中断".to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > OUTPUT_LIMIT {
            return Err("返回内容超过 4 MB".into());
        }
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "地址无效".into())
}

/// 接受 JSON 数组、带一个数组字段的对象，或每行一条 JSON。
pub fn parse_items(text: &str, key: &str) -> Result<Vec<Item>, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(vec![]);
    }
    let values = match serde_json::from_str::<Value>(text) {
        Ok(Value::Array(values)) => values,
        Ok(Value::Object(object)) if object.contains_key(key) => vec![Value::Object(object)],
        Ok(Value::Object(object)) => {
            let mut lists = object.into_iter().filter_map(|(_, value)| match value {
                Value::Array(values) => Some(values),
                _ => None,
            });
            match (lists.next(), lists.next()) {
                (Some(values), None) => values,
                _ => return Err("返回的不是列表".into()),
            }
        }
        Ok(_) => return Err("返回的不是列表".into()),
        Err(_) => text
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| serde_json::from_str(line).map_err(|_| format!("返回的不是 JSON：{}", brief(line, 80))))
            .collect::<Result<_, _>>()?,
    };
    if values.len() > ITEM_LIMIT {
        return Err(format!("一次返回了 {} 条，最多 {ITEM_LIMIT} 条，请缩小范围", values.len()));
    }
    values.into_iter().map(|value| to_item(value, key)).collect()
}

fn to_item(value: Value, key: &str) -> Result<Item, String> {
    let id = match value.get(key) {
        Some(Value::String(id)) if !id.is_empty() => id.clone(),
        Some(Value::Number(id)) => id.to_string(),
        _ => {
            let names: Vec<_> = value.as_object().into_iter().flatten().map(|(name, _)| name.as_str()).take(12).collect();
            return Err(if names.is_empty() {
                format!("内容里没有字段 {key}")
            } else {
                format!("内容里没有字段 {key}，可用的有：{}", names.join("、"))
            });
        }
    };
    let title = ["title", "name", "subject", "summary", "message"]
        .iter()
        .find_map(|name| value.get(name)?.as_str())
        .map(|title| brief(title, 200))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| id.clone());
    Ok(Item { id, title, data: value })
}

// ---- 文件夹 ----

pub struct FoundFile {
    pub item: Item,
    /// 大小和修改时间，用来判断写完没有。
    pub mark: (u64, Option<std::time::SystemTime>),
}

/// 只看这一层；同名文件删掉重建算新的，内容修改不算。
pub fn list_files(folder: &Path, pattern: &str) -> Result<Vec<FoundFile>, String> {
    let entries = std::fs::read_dir(folder).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => format!("找不到文件夹 {}", folder.display()),
        _ => format!("打不开文件夹 {}：{error}", folder.display()),
    })?;
    let patterns: Vec<Vec<char>> = pattern
        .split(';')
        .map(|part| part.trim().to_lowercase().chars().collect::<Vec<_>>())
        .filter(|part| !part.is_empty())
        .collect();
    let mut files = vec![];
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower: Vec<char> = name.to_lowercase().chars().collect();
        let is_partial = name.starts_with("~$")
            || Path::new(&name)
                .extension()
                .is_some_and(|ext| PARTIAL.iter().any(|partial| ext.eq_ignore_ascii_case(partial)));
        if is_partial || !patterns.iter().any(|pattern| is_match(pattern, &lower)) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else { continue };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().ok();
        let created = metadata.created().ok().or(modified);
        let stamp = created
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |time| time.as_millis());
        files.push(FoundFile {
            item: Item {
                id: format!("{name}|{stamp}"),
                title: name,
                data: serde_json::json!({"path": entry.path()}),
            },
            mark: (metadata.len(), modified),
        });
    }
    Ok(files)
}

/// `*` 任意长度，`?` 一个字符；`*.*` 按 Windows 习惯匹配所有文件。
fn is_match(pattern: &[char], name: &[char]) -> bool {
    if pattern == ['*', '.', '*'] {
        return true;
    }
    let (mut p, mut n) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while n < name.len() {
        if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, n));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if let Some((at, from)) = star {
            p = at + 1;
            n = from + 1;
            star = Some((at, from + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|char| *char == '*')
}

// ---- 命令和脚本 ----

/// 按用户在命令行里写的样子运行，管道和引号照常可用。
fn shell(command: &str, cwd: &str) -> tokio::process::Command {
    #[cfg(windows)]
    let mut process = {
        let mut process = tokio::process::Command::new(std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into()));
        process.raw_arg(format!("/d /s /c \"{command}\""));
        process
    };
    #[cfg(not(windows))]
    let mut process = {
        let mut process = tokio::process::Command::new("sh");
        process.args(["-c", command]);
        process
    };
    prepare(&mut process, cwd);
    process
}

pub fn script_command(script: &str, scope: &Scope<'_>) -> Result<tokio::process::Command, String> {
    if script.trim().is_empty() {
        return Err("还没有脚本".into());
    }
    if let Some(parent) = scope.script_file.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    // Windows 自带的 PowerShell 靠 BOM 认出 UTF-8；并剥离 `\\?\` 扩展前缀，避免 PowerShell 5.1 拒绝执行。
    let script_file = crate::storage_location::strip_verbatim_prefix(&scope.script_file);
    std::fs::write(&script_file, format!("\u{feff}{script}")).map_err(|error| error.to_string())?;
    let path = script_file.to_string_lossy().replace('\'', "''");
    let mut process = tokio::process::Command::new(if cfg!(windows) { "powershell.exe" } else { "pwsh" });
    process.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]).arg(format!(
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & '{path}'; exit $LASTEXITCODE"
    ));
    prepare(&mut process, scope.cwd);
    Ok(process)
}

fn prepare(process: &mut tokio::process::Command, cwd: &str) {
    process.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if !cwd.is_empty() && Path::new(cwd).is_dir() {
        process.current_dir(cwd);
    }
    #[cfg(windows)]
    process.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
}

/// 进程连同它拉起的子进程；丢弃时一起结束。
pub struct Running {
    pub child: tokio::process::Child,
    #[cfg(windows)]
    _job: Option<crate::commands::CommandJob>,
}

pub fn spawn(mut process: tokio::process::Command) -> Result<Running, String> {
    let child = process.spawn().map_err(|error| format!("启动失败：{error}"))?;
    #[cfg(windows)]
    let job = child.id().and_then(crate::acp_process::assign_kill_on_close_job).map(crate::commands::CommandJob);
    Ok(Running {
        child,
        #[cfg(windows)]
        _job: job,
    })
}

async fn drain(pipe: Option<impl AsyncRead + Unpin>) -> (Vec<u8>, bool) {
    let mut bytes = vec![];
    let Some(mut pipe) = pipe else { return (bytes, false) };
    let _ = (&mut pipe).take(OUTPUT_LIMIT).read_to_end(&mut bytes).await;
    let is_over = bytes.len() as u64 >= OUTPUT_LIMIT;
    (bytes, is_over)
}

async fn run(process: tokio::process::Command) -> Result<String, String> {
    let mut running = spawn(process)?;
    let (stdout, stderr) = (running.child.stdout.take(), running.child.stderr.take());
    let work = async {
        let ((stdout, is_over), (stderr, _)) = tokio::join!(drain(stdout), drain(stderr));
        if is_over {
            return Err("输出超过 4 MB".to_string());
        }
        let status = running.child.wait().await.map_err(|error| error.to_string())?;
        if status.success() {
            return Ok(decode(&stdout));
        }
        let reason = brief(&decode(&stderr), 300);
        Err(match (reason.is_empty(), status.code()) {
            (false, _) => reason,
            (true, Some(code)) => format!("退出码 {code}"),
            (true, None) => "被中断".into(),
        })
    };
    tokio::time::timeout(RUN_TIMEOUT, work)
        .await
        .unwrap_or_else(|_| Err(format!("运行超过 {} 秒，已停止", RUN_TIMEOUT.as_secs())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(text: &str, key: &str) -> Vec<String> {
        parse_items(text, key).unwrap().into_iter().map(|item| item.id).collect()
    }

    #[test]
    fn accepts_arrays_wrapped_lists_and_json_lines() {
        assert_eq!(ids(r#"[{"number":7,"title":"甲"}]"#, "number"), ["7"]);
        assert_eq!(ids(r#"{"total":2,"items":[{"id":"a"},{"id":"b"}]}"#, "id"), ["a", "b"]);
        assert_eq!(ids("\u{feff}{\"id\":\"a\"}\r\n{\"id\":\"b\"}\r\n", "id"), ["a", "b"]);
        assert_eq!(ids(r#"{"id":"one","tags":["x"]}"#, "id"), ["one"]);
        assert!(ids("  \n", "id").is_empty());
    }

    #[test]
    fn explains_what_is_wrong() {
        let error = parse_items(r#"[{"number":1,"title":"甲"}]"#, "id").unwrap_err();
        assert!(error.contains("number") && error.contains("title"), "{error}");
        assert!(parse_items("<html>登录</html>", "id").unwrap_err().contains("不是 JSON"));
        assert!(parse_items(r#"{"a":[],"b":[]}"#, "id").unwrap_err().contains("不是列表"));
    }

    #[test]
    fn matches_wildcards() {
        let check = |pattern: &str, name: &str| is_match(&pattern.chars().collect::<Vec<_>>(), &name.chars().collect::<Vec<_>>());
        assert!(check("*对账*.xlsx", "12月渠道对账.xlsx"));
        assert!(!check("*对账*.xlsx", "对账.xls"));
        assert!(check("*.*", "无扩展名"));
        assert!(check("log-?.txt", "log-1.txt"));
        assert!(!check("log-?.txt", "log-12.txt"));
    }

    #[test]
    fn lists_finished_files_only() {
        let root = tempfile::tempdir().unwrap();
        for name in ["A.XLSX", "b.xlsx.crdownload", "~$a.xlsx", "c.txt"] {
            std::fs::write(root.path().join(name), "x").unwrap();
        }
        std::fs::create_dir(root.path().join("d.xlsx")).unwrap();
        let names: Vec<_> = list_files(root.path(), "*.xlsx").unwrap().into_iter().map(|file| file.item.title).collect();
        assert_eq!(names, ["A.XLSX"]);
        assert_eq!(list_files(root.path(), "*.xlsx; *.txt").unwrap().len(), 2);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn runs_commands_and_scripts() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().to_string_lossy().into_owned();
        let scope = Scope { cwd: &cwd, header: None, script_file: root.path().join("it's.ps1") };
        std::fs::write(root.path().join("list.json"), r#"[{"id":1,"title":"中文"}]"#).unwrap();
        let command = |command: &str| Source::Command { command: command.into(), key: "id".into(), minutes: 1 };
        let items = read(&command(r#"type "list.json" | findstr id"#), &scope).await.unwrap();
        assert_eq!(items[0].title, "中文");
        // cmd 自己的报错是系统代码页，不能变成乱码。
        let error = read(&command("no-such-command-aaw"), &scope).await.unwrap_err();
        assert!(!error.contains('\u{fffd}'), "{error}");

        let script = |script: &str| Source::Script { script: script.into(), minutes: 1 };
        let items = read(&script("@{ id = 'a'; title = '你好' } | ConvertTo-Json -Compress"), &scope).await.unwrap();
        assert_eq!((items[0].id.as_str(), items[0].title.as_str()), ("a", "你好"));
        // 即使上游传入 canonicalize() 产生的 \\?\ 路径，Windows PowerShell 5.1 也必须能正常执行脚本。
        let canonical_scope = Scope {
            cwd: &cwd,
            header: None,
            script_file: root.path().canonicalize().unwrap().join("canonical.ps1"),
        };
        let canonical_items = read(&script("@{ id = 'b'; title = '通过' } | ConvertTo-Json -Compress"), &canonical_scope).await.unwrap();
        assert_eq!((canonical_items[0].id.as_str(), canonical_items[0].title.as_str()), ("b", "通过"));
        assert!(read(&script("throw '取不到'"), &scope).await.unwrap_err().contains("取不到"));
        assert_eq!(read(&script("exit 3"), &scope).await.unwrap_err(), "退出码 3");
    }

    #[tokio::test]
    async fn requests_send_the_header_and_never_leak_the_address() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0; 4096];
            let size = stream.read(&mut buffer).await.unwrap();
            let body = r#"[{"id":"T-1","name":"工单"}]"#;
            stream
                .write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes())
                .await
                .unwrap();
            String::from_utf8_lossy(&buffer[..size]).into_owned()
        });
        let text = request(&format!("http://127.0.0.1:{port}/list"), Some("X-Token: abc")).await.unwrap();
        assert_eq!(parse_items(&text, "id").unwrap()[0].title, "工单");
        assert!(server.await.unwrap().to_lowercase().contains("x-token: abc"));
        let error = request(&format!("http://127.0.0.1:{port}/list?token=secret"), None).await.unwrap_err();
        assert!(!error.contains("secret"), "{error}");
        assert!(request("http://127.0.0.1/", Some("没有冒号")).await.unwrap_err().contains("名称: 值"));
    }
}
