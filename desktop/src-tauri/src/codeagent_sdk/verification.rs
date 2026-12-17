//! 独立验收脚本和常规回归都调用生产宿主，使用真实回环套接字与 Tauri Channel。
//! 不把发现记录、原始报文、用户会话或模型输出写到测试日志。
use super::binding;
mod continuity;
mod message_pages;
use super::*;
use std::{path::PathBuf, time::Instant};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

fn sdk_sample() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/codeagent-1.2616.01.json");
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

struct Probe<'a> {
    host: &'a CodeAgentHost,
    handle: &'a str,
    directory: &'a str,
}

impl Probe<'_> {
    async fn call(&self, method: &str, mut params: Value) -> Value {
        params["directory"] = json!(self.directory);
        self.server(method, params).await
    }

    async fn server(&self, method: &str, params: Value) -> Value {
        self.host
            .request(self.handle, method, params.as_object().unwrap().clone())
            .await
            .unwrap_or_else(|e| panic!("{method} {e}"))
    }
    async fn subscribe(&self) -> UnboundedReceiver<Value> {
        self.subscribe_workspace(None).await
    }
    async fn subscribe_workspace(&self, workspace: Option<String>) -> UnboundedReceiver<Value> {
        let (tx, rx) = unbounded_channel();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let _ = tx.send(serde_json::from_str::<Value>(&raw).unwrap());
            }
            Ok(())
        });
        self.host
            .subscribe(
                self.handle.into(),
                self.directory.into(),
                workspace,
                "probe".into(),
                channel,
            )
            .await
            .unwrap();
        rx
    }

    async fn prompt(&self, id: &str, message: &str, text: &str) -> String {
        let value = self
            .call(
                "session.promptAsync",
                json!({"sessionID":id,"messageID":message,"permission_mode":"default","parts":[{"type":"text","text":text}]}),
            )
            .await;
        if value.is_null() {
            return message.into();
        }
        assert!(
            value["session_id"] == id && value["prompt_id"].is_string(),
            "受理回执归属不符"
        );
        value["message_id"]
            .as_str()
            .expect("受理回执缺少消息 ID")
            .into()
    }

    async fn mock_flow(&self) -> String {
        let started = Instant::now();
        let mut rx = self.subscribe().await;
        event(&mut rx, None, "server.connected").await;
        let created = self
            .call("session.create", json!({"title":"隔离契约测试"}))
            .await;
        let id = created["id"].as_str().unwrap();
        assert!(created["directory"] == self.directory);
        assert!(self.call("session.get", json!({"sessionID":id})).await["id"] == id);
        let empty = self.message_page(id, 1, None).await;
        assert!(empty.data.is_empty(), "新会话应返回空消息页");
        let dispatch = Instant::now();
        self.prompt(id, "msg_1", "hello").await;
        let accepted = dispatch.elapsed().as_millis();
        let busy = event(&mut rx, Some(id), "session.status").await;
        assert!(busy["status"]["type"] == "busy");
        for block in sdk_sample()["streamBlocks"].as_array().unwrap() {
            let opening = event(&mut rx, Some(id), "message.part.updated").await;
            let part = &opening["part"];
            assert!(part["text"] == "" && part["id"] == block["id"]);
            let mut text = String::new();
            for chunk in block["chunks"].as_array().unwrap() {
                let delta = event(&mut rx, Some(id), "message.part.delta").await;
                assert_eq!(delta["messageID"], part["messageID"]);
                assert_eq!(delta["partID"], block["partID"]);
                assert_eq!(delta["field"], block["field"]);
                assert_eq!(&delta["delta"], chunk);
                text.push_str(delta["delta"].as_str().unwrap());
            }
            let snapshot = event(&mut rx, Some(id), "message.part.updated").await;
            assert_eq!(snapshot["part"]["id"], part["id"]);
            assert_eq!(snapshot["part"]["text"], text);
        }
        event(&mut rx, Some(id), "session.idle").await;
        println!("通过　会话创建、异步受理与中文增量和完整快照　受理 {accepted} ms");

        self.prompt(id, "msg_2", "[approval]").await;
        let permission = event(&mut rx, Some(id), "permission.asked").await;
        let pending = self.call("permission.list", json!({})).await;
        assert!(pending[0]["id"] == permission["id"]);
        let foreign = tempfile::tempdir().unwrap();
        let params =
            json!({"directory":foreign.path(),"requestID":permission["id"],"reply":"once"});
        let err = self
            .host
            .request(
                self.handle,
                "permission.reply",
                params.as_object().unwrap().clone(),
            )
            .await
            .unwrap_err();
        assert!(err.starts_with("SDK_REJECTED"));
        assert!(
            self.call(
                "permission.reply",
                json!({"requestID":permission["id"],"reply":"once"})
            )
            .await
                == true
        );
        let question = event(&mut rx, Some(id), "question.asked").await;
        assert!(self.call("question.list", json!({})).await[0]["id"] == question["id"]);
        assert!(
            self.call(
                "question.reply",
                json!({"requestID":question["id"],"answers":[["继续"]]})
            )
            .await
                == true
        );
        event(&mut rx, Some(id), "session.idle").await;
        assert!(self.call("permission.list", json!({})).await == json!([]));
        assert!(self.call("question.list", json!({})).await == json!([]));
        println!("通过　跨目录错误回复被拒绝，同目录审批与问答分别确认");

        self.prompt(id, "msg_3", "[disconnect]").await;
        event(&mut rx, None, "transport.disconnected").await;
        let reconnect = Instant::now();
        rx = self.subscribe().await;
        event(&mut rx, None, "server.connected").await;
        let status = self.call("session.status", json!({})).await;
        assert!(status[id]["type"] == "idle");
        let missing = self.message_page(id, 1, Some("missing")).await;
        assert!(missing.data.is_empty(), "失效的 before 应返回空消息页");
        let history = self.check_pagination(id).await;
        assert!(history.len() == 6);
        assert_eq!(history[5]["info"]["tokens"], sdk_sample()["tokens"]);
        assert!(
            history[5]["info"]["parentID"] == "msg_3"
                && history[5]["info"]["time"]["completed"].is_u64()
        );
        let reply = &history[5];
        assert!(
            reply["parts"][0]["type"] == "reasoning"
                && reply["parts"][0]["messageID"] != reply["info"]["id"]
                && reply["parts"][0]["sessionID"] == id
                && reply["parts"][1]["text"] == "断流后完成"
        );
        let older = self.message_page(id, 2, Some("msg_3")).await;
        assert!(older.data[0]["info"]["id"] == "msg_2");
        println!(
            "通过　断流、重连、状态与分页历史核对　恢复 {} ms",
            reconnect.elapsed().as_millis()
        );

        self.prompt(id, "msg_4", "[hold]").await;
        event(&mut rx, Some(id), "session.status").await;
        let abort = Instant::now();
        assert!(self.call("session.abort", json!({"sessionID":id})).await == true);
        event(&mut rx, Some(id), "session.idle").await;
        println!(
            "通过　取消仅作用于指定会话　终态 {} ms",
            abort.elapsed().as_millis()
        );

        let params = json!({"directory":self.directory,"sessionID":id,"messageID":"msg_5","parts":[{"type":"text","text":"[drop-accept]"}]});
        let err = self
            .host
            .request(
                self.handle,
                "session.promptAsync",
                params.as_object().unwrap().clone(),
            )
            .await
            .unwrap_err();
        assert!(err.starts_with("SDK_UNKNOWN"));
        event(&mut rx, None, "transport.disconnected").await;
        let messages = self.message_page(id, 10, None).await;
        assert!(
            messages
                .data
                .iter()
                .filter(|m| m["info"]["id"] == "msg_5")
                .count()
                == 1
        );
        self.mock_extensions(id).await;
        println!(
            "通过　回执丢失时保留未知结果，未自动重发　全链路 {} ms",
            started.elapsed().as_millis()
        );
        id.to_owned()
    }

    // 仅由脚本的 -Mock 分支及自动创建的临时服务调用，管理类写入只影响内存。
    async fn mock_extensions(&self, id: &str) {
        let mut rx = self.subscribe().await;
        event(&mut rx, None, "server.connected").await;
        let (tx, mut global) = unbounded_channel();
        self.host
            .subscribe(
                self.handle.into(),
                String::new(),
                None,
                "all".into(),
                Channel::new(move |body| {
                    if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                        let _ = tx.send(serde_json::from_str::<Value>(&raw).unwrap());
                    }
                    Ok(())
                }),
            )
            .await
            .unwrap();
        event(&mut global, None, "server.connected").await;
        let fork = self
            .call("session.fork", json!({"sessionID":id,"messageID":"msg_1"}))
            .await;
        let child = fork["id"].as_str().unwrap();
        assert!(fork["parentID"] == id && child != id);
        let cross = tokio::time::timeout(CONNECT, global.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(
            cross["directory"] == self.directory
                && cross["payload"]["properties"]["sessionID"] == child
        );
        self.host.unsubscribe(self.handle, "all");
        assert!(self.call("session.children", json!({"sessionID":id})).await[0]["id"] == child);
        assert!(
            self.call("session.update", json!({"sessionID":child,"title":"child"}))
                .await["title"]
                == "child"
        );
        assert!(
            self.call("session.context", json!({"sessionID":child}))
                .await["session_id"]
                == child
        );
        assert!(
            self.call(
                "session.command",
                json!({"sessionID":child,"command":"echo","arguments":"ok"})
            )
            .await["parts"]
                .as_array()
                .unwrap()
                .iter()
                .any(|part| part["type"] == "text" && part["text"] == "ok")
        );
        assert!(
            self.server(
                "session.diff",
                json!({"sessionID":child,"messageID":"msg_1"})
            )
            .await[0]["status"]
                == "modified"
        );
        assert!(
            self.call(
                "session.summarize",
                json!({"sessionID":child,"providerID":"mock","modelID":"test"})
            )
            .await
                == true
        );
        assert!(
            self.call(
                "session.revert",
                json!({"sessionID":child,"messageID":"msg_1"})
            )
            .await["revert"]["messageID"]
                == "msg_1"
        );
        self.prompt(child, "msg_6", "[approval]").await;
        let permission = event(&mut rx, Some(child), "permission.asked").await;
        self.call(
            "permission.reply",
            json!({"requestID":permission["id"],"reply":"once"}),
        )
        .await;
        let question = event(&mut rx, Some(child), "question.asked").await;
        assert!(
            self.call("question.reject", json!({"requestID":question["id"]}))
                .await
                == true
        );
        event(&mut rx, Some(child), "session.idle").await;
        assert!(
            self.call("session.delete", json!({"sessionID":child}))
                .await
                == true
        );
        println!("通过　全局流、分叉、命令、上下文、差异、摘要、回退及拒答");

        let ws = self
            .server("workspaces.create", json!({"cwd":self.directory}))
            .await;
        let key = json!({"workspaceId":ws["id"]});
        assert!(
            self.server("workspaces.list", json!({"cwd":self.directory}))
                .await["data"][0]["id"]
                == ws["id"]
        );
        assert!(self.server("workspaces.get", key.clone()).await["cwd"] == self.directory);
        for method in [
            "workspaces.agents",
            "workspaces.commands",
            "workspaces.skills",
            "workspaces.tools",
        ] {
            let page = self.server(method, key.clone()).await;
            assert!(page["data"][0]["name"].is_string());
            if matches!(method, "workspaces.skills" | "workspaces.tools") {
                let mut next = key.clone();
                next["cursor"] = page["next_cursor"].clone();
                assert_eq!(
                    self.server(method, next).await,
                    sdk_sample()["workspacePageExample"]
                );
            }
        }
        assert!(self.call("find.files", json!({"query":"fixture"})).await[0] == "fixture.txt");
        assert!(self.call("command.list", json!({})).await[0]["name"] == "echo");
        assert!(
            self.call(
                "app.log",
                json!({"service":"fixture","level":"debug","message":"test"})
            )
            .await
                == true
        );
        assert!(self.call("app.agents", json!({})).await[0]["name"] == "mock");
        assert!(self.server("provider.auth", json!({})).await["mock"].is_array());
        assert_eq!(
            self.call("config.providers", json!({})).await["providers"][0],
            sdk_sample()["catalog"]["providers"][0]
        );
        self.server("global.config.update", json!({"language":"en"}))
            .await;
        self.call("config.update", json!({"language":"zh"})).await;
        assert!(self.server("global.config.get", json!({})).await["language"] == "en");
        assert!(self.call("config.get", json!({})).await["language"] == "zh");
        let mcp = json!({"name":"mock"});
        assert!(
            self.call("mcp.add", json!({"source":"market","mcpId":"mock"}))
                .await["success"]
                == true
        );
        assert!(self.call("mcp.connect", mcp.clone()).await == true);
        assert!(self.call("mcp.status", json!({})).await["mock"]["status"] == "connected");
        assert!(self.call("mcp.disconnect", mcp.clone()).await == true);
        assert!(self.call("mcp.remove", mcp).await["deleted"] == true);
        let skill = json!({"id":"test"});
        assert!(self.server("skills.add", skill.clone()).await["success"] == true);
        assert!(self.server("skills.exists", skill.clone()).await["data"]["isExist"] == true);
        assert!(self.call("skill.list", json!({})).await[0]["name"] == "test");
        for method in ["skills.disable", "skills.enable", "skills.remove"] {
            assert!(self.server(method, skill.clone()).await["success"] == true);
        }
        assert!(
            self.call("server.reload", json!({"types":["skills"]}))
                .await["results"]["skills"]["failed"]
                == 0
        );
        let denied = self
            .host
            .request(
                self.handle,
                "instance.dispose",
                json!({"directory":self.directory})
                    .as_object()
                    .unwrap()
                    .clone(),
            )
            .await
            .unwrap_err();
        assert!(denied.starts_with("SDK_UNSUPPORTED"));
        println!("通过　工作区、模型、配置隔离、MCP、技能和重载。拒绝未经独占确认的销毁操作");
    }

    // 验收和 Desktop 走相同的会话请求校验。绑定记录只落在验收临时目录。
    async fn open_session(
        &self,
        data: &std::path::Path,
        source: Option<&str>,
    ) -> (String, UnboundedReceiver<Value>) {
        self.open_with_roots(data, source, &[]).await
    }

    async fn open_with_roots(
        &self,
        data: &std::path::Path,
        source: Option<&str>,
        roots: &[&std::path::Path],
    ) -> (String, UnboundedReceiver<Value>) {
        let operation = if source.is_some() {
            "session.get"
        } else {
            "session.create"
        };
        let spec: scope::Scope = serde_json::from_value(json!({
            "project":self.directory, "directory":self.directory, "roots":roots,
            "servers":[], "operation":operation, "source":source
        }))
        .unwrap();
        spec.check().unwrap();
        let session = Arc::new(scope::Session::new(
            spec,
            crate::mcp_management::empty_plugins(),
            data.to_owned(),
        ));
        lock(&self.host.registry)
            .handles
            .get_mut(self.handle)
            .unwrap()
            .session = Some(session.clone());
        let params = match source {
            Some(id) => json!({"sessionID":id}),
            None => json!({"title":"AAW SDK 验收","permission_mode":"default"}),
        };
        let info = self.call(operation, params).await;
        let id = info["id"].as_str().unwrap();
        let native = scope::workspace_id(&info, "workspaceID");
        assert!(session.can_subscribe(native));
        assert_eq!(info["directory"], self.directory);
        let mut rx = self.subscribe_workspace(native.map(str::to_owned)).await;
        event(&mut rx, None, "server.connected").await;
        println!("通过　按验收项目目录核验工作区、原会话身份和事件订阅");
        (id.into(), rx)
    }

    async fn real_flow(&self, exercise: bool) {
        let mut rx = self.subscribe().await;
        event(&mut rx, None, "server.connected").await;
        let status = self.call("session.status", json!({})).await;
        assert!(status.is_object());
        println!("通过　目标服务的项目事件和状态查询");
        if !exercise {
            println!("未测　真实会话写入，需显式指定 -ExerciseSession");
            return;
        }
        self.host.unsubscribe(self.handle, "probe");
        let data = tempfile::tempdir().unwrap();
        let (id, mut rx) = self.open_session(data.path(), None).await;
        self.send_verified(
            &id,
            &mut rx,
            "仅回复 OK。请勿调用工具或读取、修改任何文件。",
        )
        .await;
    }

    async fn send_verified(
        &self,
        id: &str,
        rx: &mut UnboundedReceiver<Value>,
        text: &str,
    ) -> String {
        let message = format!("msg_{}", uuid::Uuid::new_v4().simple());
        let message = self.prompt(id, &message, text).await;
        let result = tokio::time::timeout(TIMEOUT, async {
            while let Some(event) = rx.recv().await {
                let props = &event["properties"];
                if event["type"] == "transport.disconnected" {
                    return false;
                }
                if props["sessionID"] != id {
                    continue;
                }
                match event["type"].as_str() {
                    Some("session.error") => return false,
                    Some("permission.asked") => {
                        self.call(
                            "permission.reply",
                            json!({"requestID":props["id"],"reply":"reject"}),
                        )
                        .await;
                    }
                    Some("question.asked") => {
                        self.call("question.reject", json!({"requestID":props["id"]}))
                            .await;
                    }
                    Some("session.idle") => return true,
                    Some("session.status") if props["status"]["type"] == "idle" => return true,
                    _ => {}
                }
            }
            false
        })
        .await;
        if !matches!(result, Ok(true)) {
            let _ = self
                .host
                .request(
                    self.handle,
                    "session.abort",
                    json!({"directory":self.directory,"sessionID":id})
                        .as_object()
                        .unwrap()
                        .clone(),
                )
                .await;
            panic!("真实会话没有收到可核对的终态，已尝试取消");
        }
        let history = self.message_page(id, 10, None).await;
        let reply = history
            .data
            .iter()
            .rev()
            .find(|m| m["info"]["parentID"] == message && m["info"]["role"] == "assistant")
            .expect("当前请求没有对应回复");
        assert!(reply["info"]["error"].is_null(), "当前请求回复失败");
        println!("通过　单次发送和终态历史核对");
        reply["parts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["type"] == "text")
            .filter_map(|p| p["text"].as_str())
            .collect()
    }
}

async fn event(rx: &mut UnboundedReceiver<Value>, id: Option<&str>, expected: &str) -> Value {
    tokio::time::timeout(CONNECT, async {
        while let Some(event) = rx.recv().await {
            if event["type"] == expected
                && id.is_none_or(|id| event["properties"]["sessionID"] == id)
            {
                return event["properties"].clone();
            }
        }
        panic!("事件流在 {expected} 到达前中断");
    })
    .await
    .unwrap_or_else(|_| panic!("等待 {expected} 超时"))
}

async fn verify(
    host: &CodeAgentHost,
    connection: &Connection,
    project: &str,
    mock: bool,
    exercise: bool,
) {
    let probe = Probe {
        host,
        handle: &connection.handle,
        directory: project,
    };
    let first = Instant::now();
    let list = probe
        .call("session.list", json!({"scope":"project","limit":100}))
        .await;
    assert!(list.is_array());
    println!("通过　项目会话列表 {} ms", first.elapsed().as_millis());
    if mock {
        assert!(connection.version == "1.0.0-aaw-mock" && list == json!([]));
        let original = probe.mock_flow().await;
        // 前面的增删测试已移除 test，给恢复后的目录清单准备独立样本。
        assert_eq!(
            probe.server("skills.add", json!({"id":"resume"})).await["success"],
            true
        );
        host.unsubscribe(&connection.handle, "probe");
        assert!(scope::catalog_read("global.config.get"));
        assert_eq!(
            super::client_request(&host, connection.handle.clone(), "global.config.get".into(), Map::new()).await.unwrap(),
            json!({"model":"mock/test"})
        );
        let data = tempfile::tempdir().unwrap();
        let (id, _rx) = probe.open_session(data.path(), Some(&original)).await;
        assert_eq!(id, original);
        let info = probe.call("session.get", json!({"sessionID":id})).await;
        assert!(info["workspaceID"] == "default" && info["projectID"] == "default");
        assert_eq!(
            probe.call("skill.list", json!({})).await[0]["name"],
            "resume"
        );
        assert!(!probe.message_page(&id, 10, None).await.data.is_empty());
        // 绑定真实会话后必须能读取上下文和变更，未绑定和越权请求仍被拒绝。
        let context = probe.call("session.context", json!({"sessionID":id})).await;
        assert_eq!(context["session_id"], id);
        assert_eq!(context["token_budget"]["available"], 4096);
        assert_eq!(probe.server("session.diff", json!({"sessionID":id})).await[0]["status"], "modified");
        for method in ["session.context", "session.diff"] {
            assert!(host.request(&connection.handle, method, Map::from_iter([
                ("sessionID".into(), json!("different-session"))
            ])).await.is_err());
            assert!(!scope::catalog_read(method));
        }
        println!("通过　旧会话按原 ID 恢复历史、上下文和文件变更，单目录按实际路径查询技能");
    } else {
        probe.real_flow(exercise).await;
    }
    host.unsubscribe(&connection.handle, "probe");
}

#[tokio::test]
#[ignore = "由 verify-codeagent-sdk.ps1 提供隔离的项目和服务配置"]
async fn probe() {
    let host = CodeAgentHost::default();
    let binary = std::env::var("AAW_CODEAGENT_BINARY").expect("未指定 AAW_CODEAGENT_BINARY");
    let config = std::env::var("AAW_CODEAGENT_CONFIG_DIR").ok();
    let project = std::env::var("AAW_CODEAGENT_VERIFY_PROJECT").expect("未指定验收项目");
    let mode = std::env::var("AAW_CODEAGENT_VERIFY_MODE").unwrap_or_default();
    let started = Instant::now();
    let connection = host.connect(binary.clone(), config.clone()).await.unwrap();
    println!(
        "通过　服务版本 {}　就绪 {} ms",
        connection.version,
        started.elapsed().as_millis()
    );
    let warm = Instant::now();
    let second = host.connect(binary, config).await.unwrap();
    assert_ne!(second.handle, connection.handle);
    host.close(&second.handle);
    println!(
        "通过　复用服务并独立释放句柄 {} ms",
        warm.elapsed().as_millis()
    );
    verify(
        &host,
        &connection,
        &project,
        mode == "mock",
        mode == "exercise",
    )
    .await;
    host.close(&connection.handle);
    host.retire();
}

#[tokio::test]
async fn managed_mock_shares_service_and_releases_only_its_own_child() {
    let mut node = std::process::Command::new("node");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        node.creation_flags(0x0800_0000);
    }
    let output = node
        .args(["-p", "process.execPath"])
        .output()
        .expect("SDK 模拟服务需要 Node.js");
    assert!(output.status.success());
    let binary = String::from_utf8(output.stdout).unwrap().trim().to_string();
    let config = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("scripts/mock-codeagent-sdk.mjs");
    let json = json!({"binaryPath":binary,"configDir":config.path(),"args":[script]}).to_string();
    assert!(launcher::Launch::parse(&json, "other", None).is_err());
    assert!(launcher::Launch::parse(&json, &binary, project.path().to_str()).is_err());
    let open = || {
        let launch = launcher::Launch::parse(&json, &binary, config.path().to_str()).unwrap();
        move || Ok(Source::Launch(launch))
    };
    let host = CodeAgentHost::default();
    let (a, b) = tokio::join!(host.prepare(open()), host.prepare(open()));
    let (a, b) = (a.unwrap(), b.unwrap());
    let manifest = {
        let registry = lock(&host.registry);
        assert!(Arc::ptr_eq(
            &registry.handles[&a.handle].service,
            &registry.handles[&b.handle].service
        ));
        registry.managed.last().unwrap().1.manifest()
    };
    let discovery = discovery::load(&manifest, &binary, config.path().to_str()).unwrap();
    host.close(&a.handle);
    verify(&host, &b, project.path().to_str().unwrap(), true, false).await;
    let service = lock(&host.registry).handles[&b.handle].service.clone();
    let dir = project.path().to_str().unwrap();
    let params = Map::from_iter([("directory".into(), json!(dir)), ("scope".into(), json!("project"))]);
    let before = service.request("session.list", params.clone()).await.unwrap();
    assert!(!before.as_array().unwrap().is_empty());
    let connect = || service.connect_plugin(dir, "plugin:aaw:session");
    let (a, second) = tokio::join!(connect(), connect());
    assert_eq!(a.unwrap()["status"], "connected");
    assert_eq!(second.unwrap()["activation"], json!({"created":1, "removed":1, "messages":0, "connected":1}));
    assert_eq!(service.request("session.list", params).await.unwrap(), before);
    host.close(&b.handle);
    discovery.check_listener().unwrap();
    host.retire();
    assert!(!manifest.exists());
    assert!(discovery.check_listener().is_err());
}
