use desktop_java_g1::search::symbol_batch;
use hyper_lsp_core::{index::Index, *};
#[test]
fn empty_shadowed_first_page_is_not_a_miss() {
    let dir = std::path::Path::new("target").join(format!(
        "symbol-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Index::open(&dir, "W1").unwrap();
    let a = "file:///fixture/A.java".to_string();
    let b = "file:///fixture/B.java".to_string();
    let host = MemoryHost::indexed(
        "file:///fixture/",
        65536,
        [(a.clone(), "run".into()), (b.clone(), "runLater".into())].into(),
        db,
    )
    .unwrap();
    let rows = [(&a, "run"), (&b, "runLater")].map(|(uri, name)| {
        let mut item = conformance::fixture_host().0.targets.remove(0);
        item.name = name.into();
        item.uri = uri.clone();
        item.symbol_id = Some(format!("W1:m:{name}"));
        Replacement {
            uri: uri.clone(),
            facts: vec![Fact::Symbol {
                item,
                module: "m".into(),
                qualified_name: format!("Api.{name}"),
                signature: "()".into(),
            }],
        }
    });
    let c = Cancellation::default();
    host.submit(0, &rows, &c).unwrap();
    host.apply(&[Change::Edit {
        session: "S1".into(),
        document: Document {
            uri: a.clone(),
            version: 2,
        },
        text: "stop".into(),
    }])
    .unwrap();
    let mut req:Request=serde_json::from_value(serde_json::json!({"contract":"H1","requestId":"a","workspaceId":"W1","sessionId":"S1","operation":"workspaceSymbol","query":"run","revision":1,"limit":1})).unwrap();
    let first = host.workspace_symbols(&req, &c).unwrap();
    assert!(first.items.is_empty() && !first.complete && first.next_cursor.is_some());
    assert_eq!(first.status, Status::Partial);
    let search = |r: &Request| symbol_batch(&host, r.clone(), &c).unwrap();
    let next = search(&req);
    assert_eq!(next.items[0].uri, b);
    assert!(next.next_cursor.is_none() && !next.complete);
    req.query = Some("stop".into());
    let missing = search(&req);
    assert!(missing.items.is_empty() && !missing.complete);
    req.session_id = "S2".into();
    let other = search(&req);
    assert!(other.items.is_empty() && other.complete);
    req.query = Some("run".into());
    assert_eq!(search(&req).items[0].uri, a);
    host.apply(&[Change::Close {
        session: "S1".into(),
        uri: a.clone(),
    }])
    .unwrap();
    req.session_id = "S1".into();
    assert_eq!(search(&req).items[0].uri, a);
}
