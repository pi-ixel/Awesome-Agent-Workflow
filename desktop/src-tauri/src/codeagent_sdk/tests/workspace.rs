use super::*;
use std::path::Path;

fn binding_sample(name: &str, dir: &Path) -> Value {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/codeagent-1.2616.01.json");
    let sample: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let mut entry = sample["workspaceBindings"][name].clone();
    entry["directory"] = json!(dir);
    if entry.get("cwd").is_some() {
        entry["cwd"] = json!(dir);
    }
    entry
}

fn scoped(dir: &Path, roots: &[&Path], operation: &str) -> scope::Session {
    let spec: scope::Scope = serde_json::from_value(json!({
        "directory": dir, "project": dir, "roots": roots, "servers": [],
        "operation": operation, "source": (operation != "session.create").then_some("old")
    }))
    .unwrap();
    spec.check().unwrap();
    scope::Session::new(spec, crate::mcp_management::empty_plugins(), dir.to_owned())
}

async fn post(listener: &TcpListener, method: &str, expected: Value, result: Value) -> Url {
    let (socket, request) = receive_request(listener, method).await;
    let (header, data) = request.split_once("\r\n\r\n").unwrap();
    assert_eq!(serde_json::from_str::<Value>(data).unwrap(), expected);
    reply(socket, "200 OK", &result.to_string()).await;
    Url::parse("http://localhost")
        .unwrap()
        .join(header.split_whitespace().nth(1).unwrap())
        .unwrap()
}

fn workspace(dir: &Path, roots: &[&Path]) -> Value {
    json!({"cwd":dir,"additional_roots":roots,"permission_policy":{"mode":"default"}})
}

#[tokio::test]
async fn switch_restores_on_the_verified_service_with_a_separate_session_lease() {
    let (listener, file) = fixture().await;
    let path = file.path().to_owned();
    let host = CodeAgentHost::default();
    let (catalog, ()) = tokio::join!(host.open(move || identify(path)), health(&listener));
    let catalog = catalog.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let spec = || Arc::new(scoped(dir.path(), &[], "session.get"));
    let source = || Source::External(identify(file.path().into()).unwrap());
    let lease =
        |handle: &str, src, session| lock(&host.registry).lease_for_switch(handle, src, session);
    let (_other_listener, other) = fixture().await;
    assert!(
        lease(
            &catalog.handle,
            Source::External(identify(other.path().into()).unwrap()),
            spec()
        )
        .is_err()
    );
    assert!(
        lease(
            &catalog.handle,
            source(),
            Arc::new(scoped(dir.path(), &[], "session.create"))
        )
        .is_err()
    );
    let session = lease(&catalog.handle, source(), spec()).unwrap();
    assert_ne!(session.handle, catalog.handle);
    {
        let state = lock(&host.registry);
        let a = &state.handles[&catalog.handle];
        let b = &state.handles[&session.handle];
        assert!(a.session.is_none() && b.session.is_some());
        assert!(Arc::ptr_eq(&a.service, &b.service));
    }
    assert!(lease(&session.handle, source(), spec()).is_err());
    host.close(&catalog.handle);
    assert!(lease(&catalog.handle, source(), spec()).is_err());
    // 握手后应直接恢复会话，若再次握手，真实回环服务将收到错误的路径。
    let restored =
        json!({"id":"old","directory":dir.path(),"projectID":"default","workspaceID":"default"})
            .to_string();
    let (result, ()) = tokio::join!(
        host.request(
            &session.handle,
            "session.get",
            map(json!({"directory":dir.path(),"sessionID":"old"}))
        ),
        respond(&listener, "GET /api/v1/session/old?", "200 OK", &restored),
    );
    assert_eq!(result.unwrap()["id"], "old");
    host.close(&session.handle);
    assert!(lock(&host.registry).handles.is_empty());
}

#[tokio::test]
async fn single_root_first_send_creates_only_a_session_under_actual_directory() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    let session = scoped(dir, &[], "session.create");
    let (created, url) = tokio::join!(
        session.request(
            &service,
            "session.create",
            map(json!({"directory":dir,"permission_mode":"default"}))
        ),
        post(
            &listener,
            "POST /api/v1/session?",
            json!({"permission_mode":"default"}),
            json!({"id":"new","directory":dir,"projectID":"default","workspaceID":"default","permission_mode":"default"})
        )
    );
    assert_eq!(created.unwrap()["id"], "new");
    assert_eq!(
        url.query_pairs().find(|(k, _)| k == "directory").unwrap().1,
        dir.to_string_lossy()
    );
    assert!(session.can_subscribe(None));
    let (sent, url) = tokio::join!(
        session.request(&service,"session.promptAsync",map(json!({"directory":dir,"sessionID":"new","permission_mode":"default","parts":[{"type":"text","text":"你好"}]}))),
        post(&listener,"POST /api/v1/session/new/prompt_async?",json!({"permission_mode":"default","parts":[{"type":"text","text":"你好"}]}),json!({}))
    );
    sent.unwrap();
    assert!(
        url.query_pairs()
            .all(|(k, v)| k == "directory" && v == dir.to_string_lossy())
    );
}

#[tokio::test]
async fn confirmed_workspace_deletion_invalidates_the_live_service_mapping() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let session = scoped(a.path(), &[b.path()], "session.create");
    for id in ["ws_first", "ws_after"] {
        let entity =
            json!({"id":id,"cwd":a.path(),"directory":a.path(),"additional_roots":[b.path()]});
        let (result, ()) = tokio::join!(session.project_binding(&service), async {
            tokio::time::timeout(Duration::from_secs(4), async {
                respond(
                    &listener,
                    "GET /api/v1/workspaces?cwd=",
                    "200 OK",
                    &json!({"data":[entity]}).to_string(),
                )
                .await;
                respond(
                    &listener,
                    &format!("GET /api/v1/workspaces/{id} "),
                    "200 OK",
                    &entity.to_string(),
                )
                .await;
            })
            .await
            .expect("已确认失效后应重新获取项目工作区");
        });
        assert_eq!(result.unwrap(), id);
        if id == "ws_first" {
            let (lost, ()) = tokio::join!(
                service.request("workspaces.get", map(json!({"workspaceId":id}))),
                respond(
                    &listener,
                    "GET /api/v1/workspaces/ws_first ",
                    "404 Not Found",
                    SECRET
                )
            );
            assert!(lost.is_err());
        }
    }
}

#[tokio::test]
async fn concurrent_sessions_resolve_one_project_workspace() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    let b = tempfile::tempdir().unwrap();
    let roots = [b.path()];
    let first = scoped(dir, &roots, "session.create");
    let second = scoped(dir, &roots, "session.create");
    let params = map(json!({"directory":dir,"permission_mode":"default"}));
    let entity = json!({"id":"ws_a","cwd":dir,"directory":dir,"additional_roots":roots});
    let (one, two, ()) = tokio::join!(
        first.request(&service, "session.create", params.clone()),
        second.request(&service, "session.create", params),
        async {
            respond(
                &listener,
                "GET /api/v1/workspaces?cwd=",
                "200 OK",
                &json!({"data":[entity]}).to_string(),
            )
            .await;
            respond(
                &listener,
                "GET /api/v1/workspaces/ws_a ",
                "200 OK",
                &entity.to_string(),
            )
            .await;
            for id in ["one", "two"] {
                post(&listener,"POST /api/v1/session?",
                    json!({"workspaceID":"ws_a","permission_mode":"default"}),
                    json!({"id":id,"directory":dir,"workspaceID":"ws_a","permission_mode":"default"})).await;
            }
        }
    );
    assert_ne!(one.unwrap()["id"], two.unwrap()["id"]);
    // 新进程只核对已保存的项目映射。重新打开和刷新各会话不再重复请求工作区。
    let fresh = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let reopened = scoped(dir, &roots, "session.create");
    let old = scoped(dir, &roots, "session.get");
    let ((), ()) = tokio::join!(
        async {
            reopened
                .request(
                    &fresh,
                    "session.create",
                    map(json!({"directory":dir,"permission_mode":"default"})),
                )
                .await
                .unwrap();
            for _ in 0..2 {
                old.request(
                    &fresh,
                    "session.get",
                    map(json!({"directory":dir,"sessionID":"old"})),
                )
                .await
                .unwrap();
            }
        },
        async {
            respond(
                &listener,
                "GET /api/v1/workspaces/ws_a ",
                "200 OK",
                &entity.to_string(),
            )
            .await;
            post(&listener,"POST /api/v1/session?",
            json!({"workspaceID":"ws_a","permission_mode":"default"}),
            json!({"id":"three","directory":dir,"workspaceID":"ws_a","permission_mode":"default"})).await;
            for _ in 0..2 {
                respond(
                    &listener,
                    "GET /api/v1/session/old?",
                    "200 OK",
                    &json!({"id":"old","directory":dir,"workspaceID":"ws_a"}).to_string(),
                )
                .await;
            }
        }
    );
}

#[tokio::test]
async fn multi_root_create_uses_the_returned_workspace_in_the_session_body() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let other = tempfile::tempdir().unwrap();
    let roots = vec![other.path()];
    for exists in [false, true] {
        let project = tempfile::tempdir().unwrap();
        let dir = project.path();
        let session = scoped(dir, &roots, "session.create");
        let (created, ()) = tokio::join!(
            session.request(
                &service,
                "session.create",
                map(json!({"directory":dir,"permission_mode":"default"}))
            ),
            async {
                let mut entity = binding_sample("entity", dir);
                entity["additional_roots"] = json!(roots);
                let rows = if exists { json!([entity]) } else { json!([]) };
                respond(
                    &listener,
                    "GET /api/v1/workspaces?cwd=",
                    "200 OK",
                    &json!({"data":rows,"next_cursor":null}).to_string(),
                )
                .await;
                if !exists {
                    post(
                        &listener,
                        "POST /api/v1/workspaces ",
                        workspace(dir, &roots),
                        entity.clone(),
                    )
                    .await;
                }
                respond(
                    &listener,
                    "GET /api/v1/workspaces/ws_a ",
                    "200 OK",
                    &entity.to_string(),
                )
                .await;
                let url = post(&listener,"POST /api/v1/session?",
                    json!({"workspaceID":"ws_a","permission_mode":"default"}),
                    json!({"id":"new","directory":dir,"projectID":"default","workspaceID":"ws_a","permission_mode":"default"})).await;
                assert_eq!(
                    url.query_pairs().find(|(k, _)| k == "directory").unwrap().1,
                    dir.to_string_lossy()
                );
            }
        );
        assert_eq!(created.unwrap()["workspaceID"], "ws_a");
        assert!(session.can_subscribe(Some("ws_a")));
        let (history, ()) = tokio::join!(
            session.request(
                &service,
                routes::MESSAGE_PAGE,
                map(json!({"directory":dir,"sessionID":"new"}))
            ),
            async {
                let (socket, request) =
                    receive_request(&listener, "GET /api/v1/session/new/message?").await;
                assert!(!request.lines().next().unwrap().contains("workspace="));
                reply(socket, "200 OK", r#"{"messages":[]}"#).await;
            }
        );
        history.unwrap();
        let (prompt, url) = tokio::join!(
            session.request(&service, "session.promptAsync",
                map(json!({"directory":dir,"sessionID":"new","permission_mode":"default","parts":[{"type":"text","text":"读取关联目录"}]}))),
            post(&listener,"POST /api/v1/session/new/prompt_async?",
                json!({"permission_mode":"default","parts":[{"type":"text","text":"读取关联目录"}]}),
                json!({"status":"started","session_id":"new","prompt_id":"p","message_id":"server","workspace_id":""}))
        );
        assert_eq!(prompt.unwrap()["prompt_id"], "p");
        assert_eq!(
            url.query_pairs().collect::<Vec<_>>(),
            vec![("directory".into(), dir.to_string_lossy())]
        );
        // 外层是订阅路由名称。会话内仍然核对原生工作区 ID。
        assert!(session.event(&json!({"type":"message.part.updated","directory":dir,"workspace":"default","properties":{"part":{"sessionID":"new"}}})));
        assert!(!session.event(&json!({"type":"message.part.updated","directory":dir,"workspace":"default","properties":{"part":{"sessionID":"old"}}})));
        assert!(!session.event(&json!({"type":"message.updated","workspace":"ws_other","properties":{"sessionID":"new"}})));
        assert!(session.can_subscribe(Some("ws_a")));
    }
}

#[tokio::test]
async fn multi_root_create_finds_an_exact_workspace_beyond_the_first_page() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let (b, c) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let dir = project.path();
    let session = scoped(dir, &[b.path(), c.path()], "session.create");
    let (created, ()) = tokio::join!(
        session.request(
            &service,
            "session.create",
            map(json!({"directory":dir,"permission_mode":"default"}))
        ),
        async {
            respond(
                &listener,
                "GET /api/v1/workspaces?cwd=",
                "200 OK",
                &json!({"data":[
                    {"id":"ws_8","cwd":dir,"additional_roots":[]},
                    {"id":"ws_9","cwd":dir,"additional_roots":[b.path()]}
                ],"next_cursor":"next"})
                .to_string(),
            )
            .await;
            let (socket, request) = receive_request(&listener, "GET /api/v1/workspaces?").await;
            assert!(request.lines().next().unwrap().contains("cursor=next"));
            let exact = json!({"id":"ws_10","cwd":dir,"additional_roots":[c.path(),b.path()]});
            reply(socket, "200 OK", &json!({"data":[exact]}).to_string()).await;
            respond(
                &listener,
                "GET /api/v1/workspaces/ws_10 ",
                "200 OK",
                &exact.to_string(),
            )
            .await;
            post(
                &listener,
                "POST /api/v1/session?",
                json!({"workspaceID":"ws_10","permission_mode":"default"}),
                json!({"id":"new","directory":dir,"workspaceID":"ws_10","permission_mode":"default"}),
            ).await;
        }
    );
    assert_eq!(created.unwrap()["workspaceID"], "ws_10");
}

#[tokio::test]
async fn multi_root_create_checks_summary_details_before_selecting_a_workspace() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let dir = project.path();
    let session = scoped(dir, &[b.path()], "session.create");
    let (selected, ()) = tokio::join!(session.project_binding(&service), async {
        respond(
            &listener,
            "GET /api/v1/workspaces?cwd=",
            "200 OK",
            &json!({"data":[
                {"id":"ws_8","cwd":dir},
                {"id":"ws_9","cwd":dir,"additional_roots":[b.path(),dir]},
                {"id":"ws_10"}
            ]})
            .to_string(),
        )
        .await;
        for (id, roots) in [("ws_8", json!([])), ("ws_10", json!([b.path()]))] {
            respond(
                &listener,
                &format!("GET /api/v1/workspaces/{id} "),
                "200 OK",
                &json!({"id":id,"cwd":dir,"additional_roots":roots}).to_string(),
            )
            .await;
        }
    });
    assert_eq!(selected.unwrap(), "ws_10");
}

#[tokio::test]
async fn multi_root_create_distinguishes_confirmed_empty_workspace_from_other_conflicts() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let (b, c) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let dir = project.path();
    let session = scoped(dir, &[b.path()], "session.create");
    let empty = json!({"id":"ws_8","cwd":dir,"additional_roots":[]});
    let other = json!({"id":"ws_8","cwd":dir,"additional_roots":[c.path()]});
    for (created, detail, confirmed) in [
        (&empty, Some(&empty), true),
        (&empty, Some(&other), false),
        (&other, None, false),
    ] {
        let project_scope = session.project_workspace();
        let (picked, ()) = tokio::join!(project_scope.resolve_project_binding(&service), async {
            respond(
                &listener,
                "GET /api/v1/workspaces?cwd=",
                "200 OK",
                &json!({"data":[created]}).to_string(),
            )
            .await;
            post(
                &listener,
                "POST /api/v1/workspaces ",
                workspace(dir, &[b.path()]),
                created.clone(),
            )
            .await;
            if let Some(detail) = detail {
                respond(
                    &listener,
                    "GET /api/v1/workspaces/ws_8 ",
                    "200 OK",
                    &detail.to_string(),
                )
                .await;
            }
        });
        if confirmed {
            assert!(matches!(picked, Ok(scope::ProjectBinding::Empty(id)) if id == "ws_8"));
        } else {
            assert!(picked.is_err());
        }
    }
}

#[tokio::test]
async fn only_an_explicit_empty_workspace_under_the_same_directory_can_be_rebound() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let dir = project.path();
    let session = scoped(dir, &[other.path()], "session.get");
    for info in [
        json!({"id":"ws_8","cwd":dir}),
        json!({"id":"ws_8","cwd":dir,"additional_roots":null}),
        json!({"id":"ws_8","cwd":dir,"additional_roots":[other.path()]}),
        json!({"id":"ws_8","cwd":other.path(),"additional_roots":[]}),
        json!({"id":"ws_8","cwd":dir,"directory":other.path(),"additional_roots":[]}),
    ] {
        let body = info.to_string();
        let project_scope = session.project_workspace();
        let (empty, ()) = tokio::join!(
            project_scope.empty_binding(&service, "ws_8"),
            respond(&listener, "GET /api/v1/workspaces/ws_8 ", "200 OK", &body)
        );
        assert!(!empty.unwrap());
    }
}

#[tokio::test]
async fn acp_default_resumes_history_and_sends_without_any_workspace_request() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    let session = scoped(dir, &[], "session.get");
    let (opened, ()) = tokio::join!(
        async {
            let info = session
                .request(
                    &service,
                    "session.get",
                    map(json!({"directory":dir,"sessionID":"old"})),
                )
                .await?;
            assert_eq!(info["workspaceID"], "default");
            session
                .request(
                    &service,
                    routes::MESSAGE_PAGE,
                    map(json!({"directory":dir,"sessionID":"old"})),
                )
                .await
        },
        async {
            respond(
                &listener,
                "GET /api/v1/session/old?",
                "200 OK",
                &binding_sample("single", dir).to_string(),
            )
            .await;
            // 实机的 default 没有对应实体，任何额外查询或创建都会破坏恢复。
            let (socket, request) =
                receive_request(&listener, "GET /api/v1/session/old/message?").await;
            assert!(!request.lines().next().unwrap().contains("workspace="));
            reply(socket, "200 OK", r#"{"data":[{"info":{"id":"m1","sessionID":"old","role":"user"},"parts":[{"type":"text","text":"第一轮"}]}],"cursor":null}"#).await;
        }
    );
    assert_eq!(opened.unwrap()["data"][0]["parts"][0]["text"], "第一轮");
    assert_eq!(session.id().as_deref(), Some("old"));
    assert!(session.can_subscribe(None));
    assert!(!session.can_subscribe(Some("default")));
    assert!(session.event(
        &json!({"type":"message.updated","workspace":"default","properties":{"sessionID":"old"}})
    ));
    assert!(!session.event(
        &json!({"type":"message.updated","workspace":"ws_b","properties":{"sessionID":"old"}})
    ));
    let parts = json!([{"type":"text","text":"继续"}]);
    let (sent, url) = tokio::join!(
        session.request(
            &service,
            "session.promptAsync",
            map(
                json!({"directory":dir,"sessionID":"old","parts":parts,"permission_mode":"default"})
            )
        ),
        post(
            &listener,
            "POST /api/v1/session/old/prompt_async?",
            json!({"parts":parts,"permission_mode":"default"}),
            json!({})
        )
    );
    sent.unwrap();
    assert!(
        url.query_pairs()
            .all(|(k, v)| k == "directory" && v == dir.to_string_lossy())
    );
}

#[tokio::test]
async fn fork_uses_parent_workspace_and_rejects_a_different_child_snapshot() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    for child in ["ws_a", "ws_other"] {
        let session = scoped(dir, &[], "session.fork");
        let (forked, url) = tokio::join!(
            session.request(
                &service,
                "session.fork",
                map(json!({"directory":dir,"sessionID":"old","messageID":"anchor"}))
            ),
            async {
                respond(&listener, "GET /api/v1/session/old?", "200 OK",
                    &json!({"id":"old","directory":dir,"workspaceID":"ws_a","permission_mode":"default"}).to_string()).await;
                respond(
                    &listener,
                    "GET /api/v1/workspaces/ws_a ",
                    "200 OK",
                    &json!({"id":"ws_a","cwd":dir}).to_string(),
                )
                .await;
                post(&listener, "POST /api/v1/session/old/fork?", json!({"messageID":"anchor"}),
                    json!({"id":"child","directory":dir,"parentID":"old","workspaceID":child,"permission_mode":"default"})).await
            }
        );
        assert!(url.query_pairs().all(|(k, _)| k != "workspace"));
        assert_eq!(forked.is_ok(), child == "ws_a");
        assert_eq!(session.can_subscribe(Some("ws_a")), child == "ws_a");
    }
}

#[tokio::test]
async fn incorrect_project_or_placeholder_cannot_create_a_session() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    let other = tempfile::tempdir().unwrap();
    for result in [
        json!({"id":"default","cwd":dir}),
        json!({"id":"ws_b","cwd":other.path()}),
        json!({"id":"ws_a","cwd":dir,"directory":other.path()}),
        json!({"id":"ws_a","cwd":dir,"additional_roots":[dir]}),
    ] {
        let session = scoped(dir, &[other.path()], "session.create");
        let (created, _) = tokio::join!(
            session.request(
                &service,
                "session.create",
                map(json!({"directory":dir,"permission_mode":"default"}))
            ),
            async {
                respond(
                    &listener,
                    "GET /api/v1/workspaces?cwd=",
                    "200 OK",
                    r#"{"data":[],"next_cursor":null}"#,
                )
                .await;
                post(
                    &listener,
                    "POST /api/v1/workspaces ",
                    workspace(dir, &[other.path()]),
                    result,
                )
                .await
            }
        );
        assert!(created.unwrap_err().contains("目录"));
        assert!(session.id().is_none());
    }
}

#[tokio::test]
async fn legacy_multi_resume_preserves_original_and_identifies_missing_binding() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let dir = project.path();
    let session = scoped(dir, &[other.path()], "session.get");
    let original = json!({"id":"old","directory":dir,"workspaceID":"default"}).to_string();
    let (opened, ()) = tokio::join!(
        session.request(
            &service,
            "session.get",
            map(json!({"directory":dir,"sessionID":"old"}))
        ),
        respond(&listener, "GET /api/v1/session/old?", "200 OK", &original)
    );
    assert!(opened.unwrap_err().contains("原会话未绑定关联目录"));
    assert!(session.id().is_none());
    assert!(std::fs::read_dir(dir).unwrap().next().is_none());
    assert!(
        tokio::time::timeout(Duration::from_millis(40), listener.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn missing_real_workspace_and_session_have_distinct_redacted_404s() {
    let (listener, file) = fixture().await;
    let service = Service::new(identify(file.path().into()).unwrap()).unwrap();
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    for method in ["session.get", "workspaces.get"] {
        let session = scoped(dir, &[], "session.get");
        let (opened, ()) = tokio::join!(
            session.request(
                &service,
                "session.get",
                map(json!({"directory":dir,"sessionID":"old"}))
            ),
            async {
                let mut target = "GET /api/v1/session/old?";
                if method == "workspaces.get" {
                    respond(
                        &listener,
                        target,
                        "200 OK",
                        &json!({"id":"old","directory":dir,"workspaceID":"ws_missing"}).to_string(),
                    )
                    .await;
                    target = "GET /api/v1/workspaces/ws_missing ";
                }
                respond(&listener, target, "404 Not Found", SECRET).await;
            }
        );
        assert_eq!(
            opened.unwrap_err(),
            format!("SDK_REJECTED CodeAgent HTTP 404（{method}）")
        );
        assert!(session.id().is_none());
    }
}

#[tokio::test]
async fn legacy_multi_root_projects_are_committed_only_after_history_replay() {
    for count in [1, 3] {
        for previous in ["default", "ws_8"] {
            tokio::time::timeout(Duration::from_secs(10), recover_project(count, previous))
                .await
                .expect("项目有完整目录时不应再等待会话级目录记录");
        }
    }
}

#[tokio::test]
async fn deleted_workspace_is_replaced_when_opening_an_old_session_first() {
    tokio::time::timeout(Duration::from_secs(12), recover_project(2, "ws_deleted"))
        .await
        .expect("工作区已删除时应由项目层重新初始化");
}

#[tokio::test]
async fn release_after_four_seconds_still_completes_migration() {
    tokio::time::timeout(Duration::from_secs(16), recover_project(4, "default"))
        .await
        .unwrap();
}

async fn recover_project(count: usize, previous: &str) {
    use crate::session_layout::SessionIdentity;
    use std::fs;
    let root = tempfile::tempdir().unwrap();
    let cwd = root
        .path()
        .join(format!("普通项目 {}", uuid::Uuid::new_v4()));
    let related: Vec<_> = (0..count)
        .map(|i| root.path().join(format!("关联目录 {i}")))
        .collect();
    let roots: Vec<_> = related.iter().map(|v| v.as_path()).collect();
    let home = root.path().join(".cac");
    for p in [&cwd, &home].into_iter().chain(&related) {
        fs::create_dir(p).unwrap();
    }
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api/v1", listener.local_addr().unwrap());
    let discovery = home.join("server.json");
    let version = if count == 1 { "1.2616.01" } else { "1.2616.02" };
    fs::write(&discovery,json!({"baseUrl":url,"configDir":home,"pid":std::process::id(),"version":version,"token":SECRET}).to_string()).unwrap();
    let service = Service::new(identify(discovery).unwrap()).unwrap();
    let entity = json!({"id":"ws_42","cwd":cwd,"directory":cwd,"additional_roots":roots});
    let empty = json!({"id":"ws_8","cwd":cwd,"directory":cwd,"additional_roots":[]});
    fs::create_dir(home.join("state")).unwrap();
    fs::write(
        home.join("state").join("codeagent-server.jsonl"),
        format!("{empty}\n{entity}\n"),
    )
    .unwrap();
    let path = home
        .join("projects")
        .join(crate::codeagent_history::project_slug(
            cwd.to_str().unwrap(),
        ))
        .join("old.jsonl");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let original = format!(
        "{}\n{}\n",
        json!({"type":"system","subtype":"init","sessionId":"old","cwd":cwd,"workspaceID":previous}),
        json!({"type":"user","text":previous})
    );
    fs::write(&path, &original).unwrap();
    // Desktop 为多目录项目生成独立引用，AAW 存储按引用索引，原生会话按真实路径索引。
    let project = format!(
        "//aaw-project/11111111-2222-3333-4444-555555555555/{}",
        percent_encoding::utf8_percent_encode(
            cwd.to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC
        )
    );
    let register = |root: &str, sid: &str| {
        let owner = SessionIdentity::new("codeagent", root, Some(sid)).unwrap();
        fs::write(owner.ensure(&cwd).unwrap().join("messages.json"), b"[1]").unwrap();
    };
    register(&project, "old");
    // 旧版路径编码不同，回退查找也必须接受长会话头。
    let sibling = home.join("projects/legacy/sibling.jsonl");
    fs::create_dir_all(sibling.parent().unwrap()).unwrap();
    let foreign = path.with_file_name("foreign.jsonl");
    let history = |sid: &str| {
        format!(
            "{}\n{}\n",
            json!({"type":"system","subtype":"init","sessionId":sid,"cwd":cwd,"workspaceID":"default","firstPrompt":"长".repeat(6000)}),
            json!({"type":"user","text":"default"})
        )
    };
    fs::write(&sibling, history("sibling")).unwrap();
    fs::write(&foreign, history("foreign")).unwrap();
    // 升级前或删除后重新添加时，同一主目录可能留下另一个项目引用的历史。
    if count == 2 {
        let other = project.replace(
            "11111111-2222-3333-4444-555555555555",
            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        );
        register(&other, "foreign");
    }
    register(&project, "sibling");
    let occupied = path.with_file_name("occupied.jsonl");
    fs::write(
        &occupied,
        history("occupied").replacen("\"default\"", "\"ws_8\"", 1),
    )
    .unwrap();
    register(&project, "occupied");
    let guard = fs::File::open(&occupied).unwrap();
    guard.lock().unwrap();
    // 旧会话有消息快照，目录配置归项目，无需单独存储 composer.json。
    for commit in [false, true] {
        let session = scoped(&cwd, &roots, "session.get");
        let params = map(json!({"directory":cwd,"sessionID":"old"}));
        let (result, ()) = tokio::join!(
            async {
                session
                    .request(&service, "session.get", params.clone())
                    .await
                    .expect("用项目配置补绑")
            },
            async {
                if previous == "ws_deleted" && !commit {
                    respond(
                        &listener,
                        "GET /api/v1/workspaces/ws_deleted ",
                        "404 Not Found",
                        SECRET,
                    )
                    .await;
                } else if previous == "ws_8" {
                    respond(
                        &listener,
                        "GET /api/v1/workspaces/ws_8 ",
                        "200 OK",
                        &empty.to_string(),
                    )
                    .await;
                }
                if !commit {
                    let (socket, query) = receive_request(&listener, "GET ").await;
                    assert!(
                        query.starts_with("GET /api/v1/workspaces?cwd="),
                        "补绑前应先获取实际工作区"
                    );
                    reply(socket, "200 OK", &json!({"data":[entity]}).to_string()).await;
                    respond(
                        &listener,
                        "GET /api/v1/workspaces/ws_42 ",
                        "200 OK",
                        &entity.to_string(),
                    )
                    .await;
                }
                let socket = receive(&listener, "GET /api/v1/session/old?").await;
                assert_eq!(
                    fs::read_to_string(&path).unwrap(),
                    original.replacen(previous, "ws_42", 1)
                );
                reply(
                    socket,
                    "200 OK",
                    &json!({"id":"old","directory":cwd,"workspaceID":"ws_42"}).to_string(),
                )
                .await;
            }
        );
        assert_eq!(result["bindingPending"], true);
        if commit {
            session
                .request(&service, "session.confirmBinding", params)
                .await
                .unwrap();
        }
        drop(session);
        let after = if commit {
            original.replacen(previous, "ws_42", 1)
        } else {
            original.clone()
        };
        assert_eq!(fs::read_to_string(&path).unwrap(), after);
        if !commit {
            assert_eq!(fs::read_to_string(&sibling).unwrap(), history("sibling"));
        }
    }
    let expected = history("sibling").replacen(
        "\"workspaceID\":\"default\"",
        "\"workspaceID\":\"ws_42\"",
        1,
    );
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while fs::read_to_string(&sibling).ok().as_ref() != Some(&expected) {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("未打开的同项目旧会话也应完成补绑");
    tokio::time::sleep(Duration::from_millis(if count == 4 { 4200 } else { 100 })).await;
    drop(guard);
    let expected = history("occupied").replacen("\"default\"", "\"ws_42\"", 1);
    tokio::time::timeout(std::time::Duration::from_secs(4), async {
        while fs::read_to_string(&occupied).ok().as_ref() != Some(&expected) {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("被占用的空工作区旧会话释放后应自动补绑，无需逐个打开");
    let mappings = cwd.join("agents/codeagent/runtimes/sdk/workspaces");
    while !fs::read_dir(&mappings).unwrap().flatten().any(|f| {
        f.path().extension().is_some_and(|e| e == "migrated")
            && fs::read_to_string(f.path()).ok().as_deref() == Some("ws_42")
    }) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(fs::read_to_string(&foreign).unwrap(), history("foreign"));
    let reopened = scoped(&cwd, &roots, "session.get");
    let reopened_info = json!({"id":"old","directory":cwd,"workspaceID":"ws_42"}).to_string();
    // 用户在后台短暂独占会话文件时点击它，不需要手动再点一次。
    #[cfg(windows)]
    let writing = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap()
    };
    #[cfg(windows)]
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(80)).await;
        drop(writing);
    });
    let (again, ()) = tokio::join!(
        async {
            reopened
                .request(
                    &service,
                    "session.get",
                    map(json!({"directory":cwd,"sessionID":"old"})),
                )
                .await
                .expect("打开时自动等待正在写入的会话头")
        },
        respond(
            &listener,
            "GET /api/v1/session/old?",
            "200 OK",
            &reopened_info
        )
    );
    assert!(again.get("bindingPending").is_none());
    // 部分旧 Fork 只在原生接口上带 parentID，批量补绑不能预先把它认成根会话。
    let spec = serde_json::from_value(json!({
        "directory": cwd, "project": cwd, "roots": roots, "servers": [],
        "operation": "session.get", "source":"sibling", "parent":"old"
    }))
    .unwrap();
    let fork = scope::Session::new(spec, crate::mcp_management::empty_plugins(), cwd.clone());
    let info =
        json!({"id":"sibling","parentID":"old","directory":cwd,"workspaceID":"ws_42"}).to_string();
    let (opened, ()) = tokio::join!(
        fork.request(
            &service,
            "session.get",
            map(json!({"directory":cwd,"sessionID":"sibling"}))
        ),
        respond(&listener, "GET /api/v1/session/sibling?", "200 OK", &info)
    );
    assert_eq!(
        opened.expect("批量补绑后应按原父会话打开分支")["parentID"],
        "old"
    );
}
