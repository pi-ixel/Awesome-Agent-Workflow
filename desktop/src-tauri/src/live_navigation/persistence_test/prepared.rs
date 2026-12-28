use super::*;
use crate::language_services::inventory::SOURCE_STREAMS;
use hyper_lsp_core::shared::WorkspaceFiles;
use std::fs;

#[test]
fn prepared_java_requires_continuous_coverage() {
    const CHILD: &str = "AAW_JAVA_COVERAGE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        for variant in ["mixed"] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "live_navigation::persistence_test::prepared::prepared_java_requires_continuous_coverage", "--nocapture"])
                .env(CHILD, variant).status().unwrap();
            assert!(status.success(), "{variant}");
        }
        return;
    }
    let variant = std::env::var(CHILD).unwrap();
    let mixed = variant == "mixed";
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
    for n in 0..640 {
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
    let position = hyper_lsp_core::position(source, source.find("run").unwrap() + 1).unwrap();
    let query = |seq| {
        scope.query(seq,json!({"op":"implementation","source":source,"position":position,"includeCandidates":true,"path":display_path(&api)}),&Windows::default(),None)
    };
    let path = display_path(&target);

    let deadline=Instant::now()+Duration::from_secs(90);
    let status=||run("indexStatus");
    let read=|tag:&str|{
        SOURCE_STREAMS.store(0,Ordering::Relaxed);
        let seq=scope.cancel();
        let now=Instant::now();
        let reply=query(seq).unwrap();
        let hit=reply["items"].as_array().unwrap().iter().any(|v|v["path"]==path && v["exact"]==true);
        let cache=scope.cache.lock().unwrap();
        eprintln!("EARLY {tag} hit={hit} elapsed={:?} prepared={} manifest={} domain={} pending={} streams={} complete={} epoch={} items={}",now.elapsed(),cache.prepared_saved,cache.inventory.is_some(),cache.domain.is_some(),cache.pending.len(),SOURCE_STREAMS.load(Ordering::Relaxed),reply["complete"],reply["epoch"],reply["items"].as_array().unwrap().len());
        (seq,reply,hit,cache.prepared_saved)
    };
    run("indexStart");
    loop {
        let state=status();
        assert!(Instant::now()<deadline && matches!(state["phase"].as_str(),Some("scanning"|"indexing")),"{state}");
        if state["phase"]=="indexing" && state["indexed"].as_u64().unwrap()>0{break}
        std::thread::sleep(Duration::from_millis(1));
    }
    let (seq,first,hit,_)=read("during");
    assert!(hit);
    let proof=json!({"op":"confirm","epoch":first["epoch"],"path":path});
    assert_eq!(scope.confirm(seq,&proof).unwrap(),true);
    let page=loop {
        let p=status();
        if p["phase"]!="indexing"{break p;}
        assert!(Instant::now()<deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    eprintln!("EARLY gate {page}");
    assert_eq!(page["phase"],"ready");
    assert_eq!(scope.confirm(seq,&proof).unwrap(),true);
    let (_,_,hit,_)=read("ready");
    assert!(hit && scope.confirm(seq,&proof).is_err());
    let (ticket,current,hit,prepared)=read("steady");
    assert!(hit);
    let ticketed=json!({"op":"confirm","epoch":current["epoch"],"path":path});
    let change=implementation.replace("run","old");
    scope.synchronize(json!({"revision":1,"alive":["doc"],"changes":[{
        "docId":"doc","path":path,"bufferVersion":1,"text":change
    }]})).unwrap();
    assert!(scope.confirm(ticket,&ticketed).is_err());
    assert!(!read("draft").2);
    assert_eq!(fs::read_to_string(&target).unwrap(),implementation);
    scope.synchronize(json!({"revision":2,"alive":[],"changes":[]})).unwrap();
    assert!(read("close").2);
    assert!(prepared,"early query left the stable ready pass without prepared coverage");
}
