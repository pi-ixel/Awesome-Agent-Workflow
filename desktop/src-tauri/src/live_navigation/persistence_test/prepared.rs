use super::*;
use crate::language_services::inventory::SOURCE_STREAMS;
use hyper_lsp_core::shared::WorkspaceFiles;
use std::fs;

#[test]
fn prepared_java_requires_continuous_coverage() {
    const CHILD: &str = "AAW_JAVA_COVERAGE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        for variant in ["normal-stream", "early-stream"] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "live_navigation::persistence_test::prepared::prepared_java_requires_continuous_coverage", "--nocapture"])
                .env(CHILD, variant).status().unwrap();
            assert!(status.success(), "{variant}");
        }
        return;
    }
    let variant = std::env::var(CHILD).unwrap();
    let early = variant.starts_with("early");
    let streamed = true;
    let mixed = true;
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
    if variant != "java" {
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
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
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

    fn count(root: &std::path::Path) {
        for entry in fs::read_dir(root).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() { count(&path); continue; }
            if let Ok(db)=rusqlite::Connection::open_with_flags(&path,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) {
                for table in ["shared_facts_v1","candidate_doc","candidate_check","candidate_lookup"] {
                    let n=db.query_row(&format!("SELECT count(*) FROM {table}"),[],|row|row.get::<_,i64>(0));
                    if n.is_ok() { eprintln!("SQL {table} {n:?}"); }
                }
            }
        }
    }
    eprintln!("SQL {variant} {page}");
    count(tmp.path());
    for _ in 0..2 {
        SOURCE_STREAMS.store(0, Ordering::Relaxed);
        let reply=query(scope.cancel()).unwrap();
        let hit=reply["items"].as_array().unwrap().iter().any(|v|v["path"]==path && v["exact"]==true);
        let prepared=scope.cache.lock().unwrap().prepared_saved;
        eprintln!("SQL {variant} prepared={prepared} reads={} hit={hit}",SOURCE_STREAMS.load(Ordering::Relaxed));
        assert!(hit);
        assert!(prepared);
    }
}
