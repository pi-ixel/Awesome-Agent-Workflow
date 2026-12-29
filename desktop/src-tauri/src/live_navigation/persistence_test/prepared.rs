use super::*;
use crate::language_services::inventory::SOURCE_STREAMS;
use hyper_lsp_core::shared::WorkspaceFiles;
use std::fs;

#[test]
fn prepared_java_requires_continuous_coverage() {
    const CHILD: &str = "AAW_JAVA_COVERAGE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        for variant in ["java", "maven", "mixed", "mixed-no-pom", "pom-edit", "normal-stream", "early", "early-stream"] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "live_navigation::persistence_test::prepared::prepared_java_requires_continuous_coverage", "--nocapture"])
                .env(CHILD, variant).status().unwrap();
            assert!(status.success(), "{variant}");
        }
        return;
    }
    let variant = std::env::var(CHILD).unwrap();
    let early = variant.starts_with("early");
    let streamed = variant.ends_with("-stream");
    let mixed = matches!(variant.as_str(), "mixed" | "mixed-no-pom") || early || streamed;
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("host");
    let local = tmp.path().join("local");
    let root = tmp.path().join("root");
    for dir in [&data, &local, &root] {
        fs::create_dir(dir).unwrap();
    }
    let root = root.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    let api = root.join("Api.java");
    let target = root.join("zzImpl0.java");
    let source = "interface Api { void run(); }";
    let implementation = "class Impl0 implements Api { public void run() {} }";
    fs::write(&api, source).unwrap();
    fs::write(&target, implementation).unwrap();
    if !matches!(variant.as_str(), "java" | "mixed-no-pom") {
        fs::write(root.join("pom.xml"), "<project><artifactId>demo</artifactId></project>").unwrap();
    }
    let client = "export function ping() { return 1; }";
    if mixed {
        fs::write(root.join("client.ts"), client).unwrap();
        fs::write(root.join("tsconfig.json"), "{}").unwrap();
    }
    let padding = " ".repeat(if streamed { 64_000 } else { 0 });
    for n in 0..96 {
        fs::write(
            root.join(format!("Noise{n}.java")),
            format!("package isolated; class Noise{n} {{}}{padding}"),
        )
        .unwrap();
    }
    lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data.clone(), json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let run = |op| indexing::dispatch(&scope, op, None).unwrap();
    let position = hyper_lsp_core::position(source, source.find("run").unwrap() + 1).unwrap();
    let query = |seq| {
        scope.query(seq,json!({"op":"implementation","source":source,"position":position,"includeCandidates":true,"path":display_path(&api)}),&Windows::default(),None)
    };
    let path = display_path(&target);
    let deadline = Instant::now() + Duration::from_secs(30);
    // Block only batch admission until the real catalog is available.
    let gate = early.then(|| scope.cache.lock().unwrap());
    let mut page = run("indexStart");
    let mut first = None;
    if early {
        while page["phase"] == "scanning" {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
            page = run("indexStatus");
        }
        assert_eq!(page["phase"], "indexing");
        let _admission = scope.indexing.foreground();
        drop(gate);
        let seq = scope.cancel();
        let reply = query(seq).unwrap();
        assert!(reply["items"].as_array().unwrap().iter().any(|v| v["path"] == path && v["exact"] == true));
        let proof = json!({"op":"confirm","epoch":reply["epoch"],"path":path});
        assert_eq!(scope.confirm(seq, &proof).unwrap(), true);
        assert_eq!(scope.cache.lock().unwrap().inventory.is_some(), streamed);
        first = Some((seq, proof));
    }
    while matches!(page["phase"].as_str(), Some("scanning" | "indexing")) {
        assert!(Instant::now() < deadline, "{page}");
        std::thread::sleep(Duration::from_millis(10));
        page = run("indexStatus");
    }
    assert_eq!(page["phase"], "ready", "{page}");
    assert_eq!(page["indexed"], if mixed {99} else {98});
    assert_eq!(page["analyzed"], page["planned"]);
    eprintln!("{variant} {page}");
    if let Some((seq, proof)) = first {
        assert_eq!(scope.confirm(seq, &proof).unwrap(), true);
        let hit = |r: &Value| r["items"].as_array().unwrap().iter()
            .any(|v| v["path"] == path && v["exact"] == true);
        for _ in 0..2 {
            SOURCE_STREAMS.store(0, Ordering::Relaxed);
            let reply = query(scope.cancel()).unwrap();
            let reads = SOURCE_STREAMS.load(Ordering::Relaxed);
            let prepared = scope.cache.lock().unwrap().prepared_saved;
            eprintln!("{variant} prepared={prepared} reads={reads} hit={}", hit(&reply));
            assert!(hit(&reply) && reply["complete"] == true);
            assert_eq!(prepared, streamed);
            assert!(if streamed { reads > 0 && reads < 98 } else { reads == 0 });
            assert!(scope.confirm(seq, &proof).is_err());
        }
        let ticket = scope.cancel();
        let current = query(ticket).unwrap();
        let proof = json!({"op":"confirm","epoch":current["epoch"],"path":path});
        assert_eq!(scope.confirm(ticket, &proof).unwrap(), true);
        scope.synchronize(json!({"revision":1,"alive":["doc"],"changes":[{
            "docId":"doc","path":path,"bufferVersion":1,"text":implementation.replace("run","old")
        }]})).unwrap();
        assert!(scope.confirm(ticket, &proof).is_err());
        let draft = query(scope.cancel()).unwrap();
        assert!(draft["items"].as_array().unwrap().iter().all(|v| v["path"] != path));
        assert_eq!(fs::read_to_string(&target).unwrap(), implementation);
        scope.synchronize(json!({"revision":2,"alive":[],"changes":[]})).unwrap();
        let restored = scope.cancel();
        let clean = query(restored).unwrap();
        assert!(hit(&clean));
        let proof = json!({"op":"confirm","epoch":clean["epoch"],"path":path});
        assert_eq!(scope.confirm(restored, &proof).unwrap(), true);
        let removed = json!({"version":1,"recent":[],"favorites":[],"removedProjects":[{"path":project}]});
        workspace_will_change(&data, None, Some(&removed.to_string()));
        assert!(scope.verify().is_err());
        assert!(scope.confirm(restored, &proof).is_err());
        assert!(query(restored).is_err());
        eprintln!("{variant} cancel, overlay, close and revoke passed");
        return;
    }
    let inventory = {
        let cache = scope.cache.lock().unwrap();
        assert!(cache.prepared_saved, "missing background proof for {variant}");
        assert_eq!(cache.has_language(Language::Web), mixed);
        cache.inventory.clone().unwrap()
    };
    if variant == "mixed-no-pom" {
        let generation = inventory.trusted_epoch().unwrap();
        assert!(inventory.authorized_digest("file:///outside", generation).is_err());
        assert!(inventory.authorized_digest("file:///outside", generation + 1).is_err());
        for (word, expected) in [("Ping", "ping"), ("Impl0", "Impl0"), ("pi", "ping")] {
            SOURCE_STREAMS.store(0, Ordering::Relaxed);
            let seq = scope.cancel();
            let result = scope.query(seq, json!({"op":"symbolsFirst","query":word}),
                &Windows::default(), None).unwrap();
            eprintln!("shared symbols {word} {result} streams={}", SOURCE_STREAMS.load(Ordering::Relaxed));
            assert_eq!(result["coverage"]["shared"], true, "{result}");
            assert!(result["items"].as_array().unwrap().iter().any(|i| i["name"] == expected));
            assert_eq!(SOURCE_STREAMS.load(Ordering::Relaxed), 0);
        }
    }
    if !matches!(variant.as_str(), "java" | "mixed-no-pom") {
        assert!(inventory.contains(Language::Java, "pom.xml"));
    }
    if mixed {
        assert!(inventory.contains(Language::Web, "tsconfig.json"));
        assert!(inventory.contains(Language::Web, "client.ts"));
        let symbols = scope.query(scope.cancel(), json!({
            "op":"documentSymbol", "path":display_path(&root.join("client.ts")), "source":client,
            "position":{"line":0,"character":0}
        }), &Windows::default(), None).unwrap();
        assert!(symbols["items"].as_array().unwrap().iter().any(|i| i["name"]=="ping"), "{symbols}");
    }
    for _ in 0..2 {
        SOURCE_STREAMS.store(0, Ordering::Relaxed);
        let seq = scope.cancel();
        let old = query(seq).unwrap();
        assert_eq!(old["complete"], true);
        assert!(
            old["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["path"] == path && r["exact"] == true)
        );
        let streams = SOURCE_STREAMS.load(Ordering::Relaxed);
        eprintln!("{variant} prepared=true reads={streams} hit=true");
        assert!(streams > 0 && streams < 98, "{streams}");
        assert!(inventory.trusted_epoch().is_some());
    }
    let seq = scope.cancel();
    let old = query(seq).unwrap();
    let proof = json!({"op":"confirm","epoch":old["epoch"],"path":path});
    assert_eq!(scope.confirm(seq, &proof).unwrap(), true);
    if variant == "pom-edit" {
        let pom = root.join("pom.xml");
        let before = fs::read_to_string(&pom).unwrap();
        let changed = before.replace("demo", "peer");
        assert_ne!(before, changed);
        assert_eq!(before.len(), changed.len());
        fs::write(pom, changed).unwrap();
        while run("indexStatus")["phase"] != "invalidated" {
            assert!(Instant::now() < deadline, "same-length model write was not observed");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(inventory.trusted_epoch().is_none());
        assert!(scope.confirm(seq, &proof).is_err());
        return;
    }
    let outcome = inventory.with_checked_root(|| {
        assert!(inventory.trusted_epoch().is_some());
        indexing::coverage::mark_lost(&scope);
        assert!(inventory.trusted_epoch().is_none());
    });
    assert!(outcome.is_err());
    assert!(inventory.trusted_epoch().is_none());
    assert!(scope.confirm(seq, &proof).is_err());
    fs::write(&target, implementation.replace("run", "old")).unwrap();
    let fresh = query(scope.cancel()).unwrap();
    assert_ne!(fresh["epoch"], old["epoch"]);
    assert!(
        fresh["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["path"] != path)
    );
}
