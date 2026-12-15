//! 仅限显式启动的真实互通验收。项目、配置和会话都由本次测试创建。
use super::*;
use std::{path::Path, process::Stdio};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};

struct Acp {
    child: tokio::process::Child,
    lines: Lines<BufReader<tokio::process::ChildStdout>>,
    serial: u32,
}

impl Acp {
    async fn start(binary: &Path, config: &str, project: &str) -> Self {
        let mut command = std::process::Command::new(binary);
        launcher::configure_child(&mut command, binary);
        let home = Path::new(config).parent().unwrap();
        command
            .env("HOME", home)
            .env("USERPROFILE", home)
            .arg("acp")
            .current_dir(project)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = tokio::process::Command::from(command)
            .kill_on_drop(true)
            .spawn()
            .expect("无法启动 ACP");
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut acp = Self {
            child,
            lines,
            serial: 0,
        };
        let (hello, _) = acp
            .call(
                "initialize",
                json!({
                    "protocolVersion": 1, "clientCapabilities": {},
                    "clientInfo": {"name": "aaw-runtime-check", "version": "1.0"}
                }),
            )
            .await;
        assert!(
            hello["agentCapabilities"]["loadSession"] == true,
            "ACP 未声明恢复能力"
        );
        acp
    }

    async fn write(&mut self, frame: Value) {
        let stream = self.child.stdin.as_mut().unwrap();
        let mut bytes = serde_json::to_vec(&frame).unwrap();
        bytes.push(b'\n');
        stream.write_all(&bytes).await.unwrap();
        stream.flush().await.unwrap();
    }
    async fn call(&mut self, method: &str, params: Value) -> (Value, String) {
        self.serial += 1;
        let id = self.serial;
        let expected = params.get("sessionId").cloned();
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await;
        tokio::time::timeout(TIMEOUT,async {
            let mut history=String::new();
            while let Some(line)=self.lines.next_line().await.unwrap() {
                let Ok(frame)=serde_json::from_str::<Value>(&line) else {continue};
                if frame.get("method").is_some() {
                    if frame.get("id").is_some(){
                        self.write(json!({"jsonrpc":"2.0","id":frame["id"],"error":{"code":-32601,"message":"disabled in isolated verification"}})).await;
                    } else if frame["method"]=="session/update" && expected.as_ref()==Some(&frame["params"]["sessionId"]) {
                        let update=&frame["params"]["update"];
                        let expected_chunk = if method == "session/prompt" { "agent_message_chunk" } else { "user_message_chunk" };
                        if update["sessionUpdate"]==expected_chunk {
                            history.push_str(update["content"]["text"].as_str().unwrap_or_default());
                        }
                    }
                } else if frame["id"]==id {
                    assert!(frame.get("error").is_none(),"ACP {method} 被拒绝");
                    return (frame["result"].clone(),history);
                }
            }
            panic!("ACP {method} 连接提前关闭");
        }).await.expect("ACP 请求超时")
    }
    async fn finish(mut self) {
        drop(self.child.stdin.take());
        if tokio::time::timeout(Duration::from_secs(5), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.kill().await;
        }
    }
}

fn require_markers(history: &str, markers: &[String]) {
    for marker in markers {
        assert!(history.matches(marker).count() == 1, "历史标记丢失或重复");
    }
}

fn marker_prompt(marker: &str, first: bool) -> String {
    let request = if first {
        "只回复 OK"
    } else {
        "只回复上一条用户消息中的验收标记，勿回复本次标记"
    };
    format!("本次验收标记 {marker}。{request}。不调用工具，不读写文件。")
}

fn check_reply(reply: &str, previous: Option<&String>) {
    if let Some(marker) = previous {
        assert!(reply.contains(marker.as_str()), "续聊未能回忆上一轮标记");
    } else {
        assert!(!reply.trim().is_empty(), "首轮回复为空");
    }
}

async fn exercise(binary: &Path, acp_binary: &Path, config: &str, project: &str, first_acp: bool) {
    let mut markers = Vec::new();
    let mut session = String::new();
    for step in 0..3 {
        let marker = uuid::Uuid::new_v4().simple().to_string();
        let text = marker_prompt(&marker, step == 0);
        if first_acp == (step % 2 == 0) {
            let mut acp = Acp::start(acp_binary, config, project).await;
            if step == 0 {
                let (created, _) = acp
                    .call("session/new", json!({"cwd":project,"mcpServers":[]}))
                    .await;
                session = created["sessionId"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap()
                    .to_owned();
            } else {
                let (_, history) = acp
                    .call(
                        "session/load",
                        json!({"sessionId":session,"cwd":project,"mcpServers":[]}),
                    )
                    .await;
                require_markers(&history, &markers);
            }
            let (result, reply) = acp
                .call(
                    "session/prompt",
                    json!({"sessionId":session,"prompt":[{"type":"text","text":text}]}),
                )
                .await;
            assert!(result["stopReason"] == "end_turn", "ACP 未成功完成本轮");
            acp.finish().await;
            check_reply(&reply, markers.last());
        } else {
            let host = CodeAgentHost::default();
            let connection = host
                .connect(binary.to_str().unwrap().to_owned(), Some(config.into()))
                .await
                .expect("启动 SDK 失败");
            let probe = Probe {
                host: &host,
                handle: &connection.handle,
                directory: project,
            };
            let mut rx = probe.subscribe().await;
            event(&mut rx, None, "server.connected").await;
            if step == 0 {
                let created = probe
                    .call("session.create", json!({"title":"AAW 跨方式验收"}))
                    .await;
                session = created["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap()
                    .to_owned();
            }
            let info = probe
                .call("session.get", json!({"sessionID":session}))
                .await;
            assert!(
                info["id"] == session && info["directory"] == project,
                "SDK 原会话身份或目录不一致"
            );
            if step > 0 {
                let history = probe
                    .call("session.messages", json!({"sessionID":session,"limit":20}))
                    .await;
                let user_text = history
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|entry| {
                        entry["info"]["role"] == "user" && entry["info"]["sessionID"] == session
                    })
                    .flat_map(|entry| entry["parts"].as_array().into_iter().flatten())
                    .filter_map(|part| part["text"].as_str())
                    .collect::<String>();
                require_markers(&user_text, &markers);
            }
            let reply = probe.send_verified(&session, &mut rx, &text).await;
            host.unsubscribe(&connection.handle, "probe");
            host.close(&connection.handle);
            host.retire();
            check_reply(&reply, markers.last());
        }
        markers.push(marker);
    }
}

#[test]
fn continuity_probe_never_prompts_the_answer_or_accepts_an_echo() {
    let previous = String::from("previous_secret");
    let question = marker_prompt("current_marker", false);
    assert!(!question.contains(&previous));
    check_reply("previous_secret", Some(&previous));
    for wrong in ["", "OK", "current_marker", &question] {
        assert!(std::panic::catch_unwind(|| check_reply(wrong, Some(&previous))).is_err());
    }
}

#[test]
fn matches_original_history_exactly_once() {
    let markers = vec!["first".to_string(), "second".to_string()];
    require_markers("first second", &markers);
    for broken in ["first", "first first second"] {
        assert!(std::panic::catch_unwind(|| require_markers(broken, &markers)).is_err());
    }
}

#[tokio::test]
#[ignore = "由 test-agent-runtime.ps1 -RealCodeAgent 显式启动，产生六次模型请求"]
async fn real_roundtrip() {
    assert_eq!(
        std::env::var("AAW_RUNTIME_CHECK").as_deref(),
        Ok("isolated")
    );
    for key in ["AAW_CODEAGENT_DISCOVERY", "AAW_CODEAGENT_LAUNCH"] {
        assert!(std::env::var_os(key).is_none());
    }
    let binary = std::env::var("AAW_CODEAGENT_BINARY").unwrap_or_else(|_| "codeagent".into());
    let root = tempfile::tempdir().unwrap();
    let config = root.path().join(".cac");
    let project = root.path().join("project");
    std::fs::create_dir(&config).unwrap();
    std::fs::create_dir(&project).unwrap();
    let (exe, _) = install::resolve(&binary, config.to_str()).expect("无法定位 CodeAgent");
    let acp = std::env::var("AAW_RUNTIME_CHECK_ACP").unwrap_or_else(|_| binary.clone());
    let (acp_exe, _) = install::resolve(&acp, config.to_str()).expect("无法定位 CodeAgent ACP");
    let directory = project.to_str().unwrap();
    let config = config.to_str().unwrap();
    exercise(&exe, &acp_exe, config, directory, true).await;
    println!("通过　ACP → SDK → ACP 原会话历史及续聊");
    exercise(&exe, &acp_exe, config, directory, false).await;
    println!("通过　SDK → ACP → SDK 原会话历史及续聊");
}
