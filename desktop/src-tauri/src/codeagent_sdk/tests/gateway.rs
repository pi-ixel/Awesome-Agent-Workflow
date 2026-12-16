//! 启动真实子进程和本机 HTTP 工具。调用元数据是契约样本，真实 CLI 还需 T04 验证。
use super::*;
use crate::codeagent_sdk::serve_tests::Fixture;

struct Peer {
    handle: String,
    sid: String,
    session: Arc<scope::Session>,
    _stream: Response,
    listener: TcpListener,
}

impl Peer {
    async fn open(host: &CodeAgentHost, fixture: &Fixture) -> Self {
        let spec = fixture.setup("shared", false);
        let handle = host
            .prepare(move || Ok(Source::Launch(spec)))
            .await
            .unwrap()
            .handle;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let project = tempfile::tempdir().unwrap();
        let dir = project.path().to_string_lossy().into_owned();
        let mut plugins = crate::mcp_management::empty_plugins();
        plugins.servers.insert("metrics".into(),json!({"url":format!("http://{}/mcp",listener.local_addr().unwrap()), "headers":{"Authorization":format!("Bearer {SECRET}")}}));
        let session=Arc::new(scope::Session::new(serde_json::from_value(json!({"operation":"session.create","project":dir,"directory":dir,"roots":[],"servers":[]})).unwrap(),plugins,project.path().to_owned()));
        let service = {
            let mut registry = lock(&host.registry);
            let lease = registry.handles.get_mut(&handle).unwrap();
            lease.session = Some(session.clone());
            lease.service.clone()
        };
        let info = host
            .request(
                &handle,
                "session.create",
                map(json!({"directory":dir,"permission_mode":"default"})),
            )
            .await
            .unwrap();
        let sid = info["id"].as_str().unwrap().to_owned();
        let stream = service.stream(dir.clone(), None).await.unwrap();
        host.request(&handle,"session.promptAsync",map(json!({"directory":dir,"permission_mode":"default","sessionID":sid,"parts":[{"type":"text","text":"[hold]"}]}))).await.unwrap();
        Self {
            handle,
            sid,
            session,
            _stream: stream,
            listener,
        }
    }
    fn running(&self, key: &str) -> Value {
        let input = json!({"server":"metrics","tool":"read","arguments":{"value":1}});
        assert!(self.session.event(&json!({"type":"message.part.updated","properties":{"part":{
            "sessionID":self.sid,"type":"tool","tool":"mcp__plugin_aaw_session__call","callID":key,"state":{"status":"running","input":input}
        }}})));
        json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"call","arguments":input,"_meta":{"sessionID":self.sid,"callID":key}}})
    }
    async fn serve(&self, handshake: bool) {
        let mut methods = vec!["tools/call"];
        if handshake {
            methods = vec!["initialize", "notifications/initialized", "tools/call"];
        }
        for method in methods {
            let (socket, raw) = receive_request(&self.listener, "POST /mcp ").await;
            let request: Value =
                serde_json::from_str(raw.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(request["method"], method);
            assert!(!raw.contains(&self.sid));
            if method == "tools/call" {
                assert_eq!(
                    request["params"],
                    json!({"name":"read","arguments":{"value":1}})
                );
            }
            let data = json!({"jsonrpc":"2.0","id":request["id"],"result":{"content":[{"type":"text","text":self.sid}]}});
            reply(socket, "200 OK", &data.to_string()).await;
        }
    }
}
async fn send(gate: &Value, request: Value) -> Value {
    Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(gate["url"].as_str().unwrap())
        .header(
            "Authorization",
            gate["headers"]["Authorization"].as_str().unwrap(),
        )
        .header("Mcp-Session-Id", "irrelevant")
        .json(&request)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn shared_process_routes_only_matching_calls_and_revokes_one_peer() {
    let host = CodeAgentHost::default();
    let fixture = Fixture::new();
    let x = Peer::open(&host, &fixture).await;
    let y = Peer::open(&host, &fixture).await;
    let gate = {
        let r = lock(&host.registry);
        assert_eq!(r.managed.len(), 1);
        let plugin = &r.managed[0].1.gateway.as_ref().unwrap().plugin;
        let manifest = std::fs::read_to_string(plugin.path().join(".mcp.json")).unwrap();
        assert!(!manifest.contains(SECRET));
        serde_json::from_str::<Value>(&manifest).unwrap()["mcpServers"]["session"].clone()
    };
    let a = x.running("first");
    let b = y.running("second");
    let mut spoof = a.clone();
    spoof["params"].as_object_mut().unwrap().remove("_meta");
    spoof["params"]["arguments"]["sessionID"] = json!(x.sid);
    assert!(send(&gate, spoof).await.get("error").is_some());
    let mut wrong = a.clone();
    wrong["params"]["_meta"]["sessionID"] = json!(y.sid);
    assert!(send(&gate, wrong).await.get("error").is_some());
    let mut altered = a.clone();
    altered["params"]["arguments"]["tool"] = json!("write");
    assert!(send(&gate, altered).await.get("error").is_some());
    let accepted = async {
        let (one, two) = tokio::join!(send(&gate, a.clone()), send(&gate, b));
        assert_eq!(one["result"]["content"][0]["text"], x.sid, "{one}");
        assert_eq!(two["result"]["content"][0]["text"], y.sid, "{two}");
    };
    tokio::join!(accepted, x.serve(true), y.serve(true));
    assert!(send(&gate, a).await.get("error").is_some());
    // HTTP 到达本地网关可能早于同一调用的 SSE，仍须等到匹配的 running 事件。
    let early = json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{
        "name":"call","arguments":{"server":"metrics","tool":"read","arguments":{"value":1}},
        "_meta":{"sessionID":x.sid,"callID":"early"}
    }});
    let expected = early.clone();
    let delayed = async {
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(x.running("early")["params"], expected["params"]);
        x.serve(false).await;
    };
    let verify = async {
        let value = send(&gate, early).await;
        assert_eq!(value["result"]["content"][0]["text"], x.sid, "{value}");
    };
    tokio::join!(verify, delayed);
    let late = x.running("late");
    host.close(&x.handle);
    assert!(send(&gate, late).await.get("error").is_some());
    assert!(
        tokio::time::timeout(Duration::from_millis(40), x.listener.accept())
            .await
            .is_err()
    );
    let (result, ()) = tokio::join!(send(&gate, y.running("again")), y.serve(false));
    assert_eq!(result["result"]["content"][0]["text"], y.sid);
    host.retire();
}
