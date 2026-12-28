use super::*;
use crate::language_services::inventory::SOURCE_STREAMS;
use hyper_lsp_core::shared::WorkspaceFiles;
use std::fs;

#[test]
fn prepared_java_requires_continuous_coverage() {

    let phase=std::env::var("Q106_PHASE").unwrap();
    assert_eq!(std::env::var("RUNNER_ENVIRONMENT").unwrap(),"github-hosted");
    let tmp=std::path::PathBuf::from(std::env::var_os("RUNNER_TEMP").unwrap()).join("q106-core-upgrade");
    if phase=="seed" {fs::create_dir(&tmp).unwrap();} else {assert!(tmp.is_dir());}
    let early=phase=="seed";
    let mixed=true;
    let streamed=true;
    let data = tmp.join("host");
    let local = tmp.join("local");
    let root = tmp.join("root");
    for dir in [&data, &local, &root] {
        if early {fs::create_dir(dir).unwrap();} else {assert!(dir.is_dir());}
    }
    let root = root.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    if early {crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    } let api = root.join("Api.java");
    let target = root.join("zzImpl0.java");
    let source = "interface Api { void run(); }";
    let implementation = "class Impl0 implements Api { public void run() {} }";
    if early {fs::write(&api, source).unwrap();
    fs::write(&target, implementation).unwrap();
    if mixed {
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
    } lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data.clone(), json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    { let run = |op| indexing::dispatch(&scope, op, None).unwrap();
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

    let dbpath=fs::read_dir(local.join("navigation-v1")).unwrap().map(|e|e.unwrap().path().join("index-v1.sqlite")).find(|p|p.is_file()).unwrap();
    let pathfile=tmp.join("dbpath");
    if early {fs::write(&pathfile,display_path(&dbpath)).unwrap();} else {assert_eq!(fs::read_to_string(&pathfile).unwrap(),display_path(&dbpath));}
    let db=rusqlite::Connection::open_with_flags(&dbpath,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let count=|name:&str| db.query_row(&format!("SELECT count(*) FROM {name}"),[],|r|r.get::<_,i64>(0));
    let tables=db.query_row("SELECT count(*) FROM sqlite_master WHERE name IN ('candidate_doc','candidate_check','candidate_lookup')",[],|r|r.get::<_,i64>(0)).unwrap();
    let facts=count("shared_facts_v1").unwrap();
    eprintln!("UPGRADE {phase} samePath=true facts={facts} tables={tables} {page}");
    assert_eq!(facts,99);
    if early {assert_eq!(tables,0);}
    drop(db);
    for _ in 0..2 {
        SOURCE_STREAMS.store(0,Ordering::Relaxed);
        let seq=scope.cancel();
        let answer=query(seq).unwrap();
        let hit=answer["items"].as_array().unwrap().iter().any(|v|v["path"]==path && v["exact"]==true);
        let proof=json!({"op":"confirm","epoch":answer["epoch"],"path":path});
        assert_eq!(scope.confirm(seq,&proof).unwrap(),true);
        let cache=scope.cache.lock().unwrap();
        let d=&cache.domain.as_ref().unwrap().0;
        eprintln!("UPGRADE {phase} hit={hit} complete={} prepared={} reads={} parses={:?} stats={:?}",answer["complete"],cache.prepared_saved,SOURCE_STREAMS.load(Ordering::Relaxed),d.parses(),d.stats());
        assert!(hit && answer["complete"]==true);
        if !early {assert_eq!(d.parses(),[0,0,0]);assert_eq!(d.stats().unwrap().2,0);}
    }
    }
    drop(scope);
    shutdown();
    assert!(released());
    let clean=fs::read_to_string(local.join("navigation-v1/grants-v1")).unwrap().ends_with("\nclean-v1");
    eprintln!("UPGRADE {phase} released=true clean={clean}");
    assert!(clean);
}
