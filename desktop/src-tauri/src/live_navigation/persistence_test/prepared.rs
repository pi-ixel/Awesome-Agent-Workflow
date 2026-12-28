use super::*;
use crate::language_services::inventory::SOURCE_STREAMS;
use hyper_lsp_core::shared::WorkspaceFiles;
use std::fs;

#[test]
fn prepared_java_requires_continuous_coverage() {
    const CHILD: &str = "AAW_JAVA_COVERAGE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "live_navigation::persistence_test::prepared::prepared_java_requires_continuous_coverage", "--nocapture"])
            .env(CHILD,"1").status().unwrap();
        assert!(status.success());
        return;
    }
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
    for n in 0..96 {
        fs::write(
            root.join(format!("Noise{n}.java")),
            format!("package isolated; class Noise{n} {{}}"),
        )
        .unwrap();
    }
    lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let run = |op| indexing::dispatch(&scope, op, None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut page = run("indexStart");
    while matches!(page["phase"].as_str(), Some("scanning" | "indexing")) {
        assert!(Instant::now() < deadline, "{page}");
        std::thread::sleep(Duration::from_millis(10));
        page = run("indexStatus");
    }
    assert_eq!(page["phase"], "ready", "{page}");
    assert_eq!(page["indexed"], 98);
    let inventory = scope.cache.lock().unwrap().inventory.clone().unwrap();
    let position = hyper_lsp_core::position(source, source.find("run").unwrap() + 1).unwrap();
    let query = |seq| {
        scope.query(seq,json!({"op":"implementation","source":source,"position":position,"includeCandidates":true,"path":display_path(&api)}),&Windows::default(),None)
    };
    let path = display_path(&target);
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
        assert!(streams > 0 && streams < 98, "{streams}");
        assert!(inventory.trusted_epoch().is_some());
    }
    let seq = scope.cancel();
    let old = query(seq).unwrap();
    let proof = json!({"op":"confirm","epoch":old["epoch"],"path":path});
    assert_eq!(scope.confirm(seq, &proof).unwrap(), true);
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
