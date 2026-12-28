//! Test-process-only measurements. No paths, document text or project names in receipts.
use super::*;
use std::{collections::BTreeSet, fs};

static FRAME: Mutex<Option<Frame>> = Mutex::new(None);

#[derive(Default)]
pub(crate) struct Frame {
    pub(crate) callbacks: usize,
    pub(crate) symbol_hash_bytes: usize,
    pub(crate) metadata: usize,
    pub(crate) entries: usize,
    pub(crate) enumerated: usize,
    pub(crate) catalog: usize,
    directories: BTreeSet<PathBuf>,
    unique: BTreeSet<PathBuf>,
    unrelated: BTreeSet<PathBuf>,
    manifest_noise: BTreeSet<String>,
    scanned_noise: usize,
    reads: usize,
    bytes: u64,
    hashed: u64,
    hashes: usize,
}

pub(crate) fn event(f: impl FnOnce(&mut Frame)) {
    if let Some(frame) = FRAME.lock().unwrap().as_mut() {
        f(frame);
    }
}

pub(crate) fn visited(uri: &str) {
    event(|m| {
        m.enumerated += 1;
        if uri.replace('\\', "/").contains("/witness/Noise") {
            m.manifest_noise.insert(uri.to_owned());
        }
    });
}

pub(crate) fn listed(path: &Path, n: usize) {
    event(|m| {
        m.entries += n;
        if path.file_name() == Some("witness".as_ref()) { m.scanned_noise += n; }
    });
}

pub(crate) fn directory(path: &Path) {
    event(|m| { m.directories.insert(path.to_owned()); });
}

pub(crate) fn read(path: &Path, bytes: u64, hashed: bool) {
    event(|m| {
        m.reads += 1;
        m.bytes += bytes;
        if hashed {
            m.hashed += bytes;
            m.hashes += 1;
        }
        m.unique.insert(path.to_owned());
        if path.parent().and_then(Path::file_name) == Some("witness".as_ref()) {
            m.unrelated.insert(path.to_owned());
        }
    });
}

fn totals(scope: &Scope) -> ([u64; 6], bool) {
    let cache = scope.cache.lock().unwrap();
    let counters = cache.domain.as_ref().map(|(domain, _)| {
        let [java, web, rust] = domain.parses();
        let (hits, misses, writes) = domain.stats().unwrap();
        [java as u64, web as u64, rust as u64, hits, misses, writes]
    }).unwrap_or_default();
    (counters, cache.inventory.is_some())
}

// Enable only in a dedicated process; captures associated worker threads too.
// Domain stats are snapshots: never subtract across a replaced runtime.
pub(crate) fn measure<T>(label: &str, action: impl FnOnce() -> T) -> (T, usize) {
    let scope = active().unwrap();
    let before = totals(&scope).0;
    assert!(FRAME.lock().unwrap().replace(Frame::default()).is_none());
    let start = Instant::now();
    let value = action();
    let elapsed = start.elapsed();
    let m = FRAME.lock().unwrap().take().unwrap();
    let (after, manifest) = totals(&scope);
    eprintln!("QUERY_PROBE {label} manifest={manifest} callbacks={} symbolSHABytes={} dirs={} entries={} catalog={} metadata={} inventoryVisits={} reads={} bytes={} unique={} witness={} streamSHA={} streamSHABytes={} [Java,Web,Rust,hits,misses,writes]={before:?}->{after:?}",
        m.callbacks,m.symbol_hash_bytes,m.directories.len(),m.entries,m.catalog,m.metadata,m.enumerated,m.reads,m.bytes,
        m.unique.len(),m.unrelated.len(),m.hashes,m.hashed);
    let touches = m.unrelated.len().max(m.manifest_noise.len()).max(m.scanned_noise);
    eprintln!("QUERY_VISITS {label} sourceWitnesses={} manifestWitnesses={} listedWitnesses={} elapsedUs={}",
        m.unrelated.len(), m.manifest_noise.len(), m.scanned_noise, elapsed.as_micros());
    (value, touches)
}

const WITNESSES: usize = 33;

#[test]
fn indexed_scale_controls() {
    let mut failed = Vec::new();
    for lang in ["java-100", "java-extended", "java-10000"] {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "live_navigation::query_probe::indexed_query_costs", "--nocapture"])
            .env("AAW_QUERY_PROBE", lang)
            .status().unwrap();
        if !status.success() { failed.push(lang); }
    }
    assert!(failed.is_empty(), "{failed:?}");
}

#[test]
fn indexed_query_costs() {
    let Ok(lang) = std::env::var("AAW_QUERY_PROBE") else {
        let mut failed = Vec::new();
        for lang in ["java", "web", "rust", "java-manifest", "web-manifest", "rust-manifest"] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "live_navigation::query_probe::indexed_query_costs", "--nocapture"])
                .env("AAW_QUERY_PROBE", lang)
                .status().unwrap();
            if !status.success() { failed.push(lang); }
        }
        assert!(failed.is_empty(), "{failed:?}");
        return;
    };
    let (witnesses, graph) = match lang.as_str() {
        "java-100" => (100, 1),
        "java-10000" => (10_000, 1),
        "java-extended" => (100, 3),
        _ => (WITNESSES, 0),
    };
    let manifest = graph > 0 || lang.ends_with("-manifest");
    let lang = if graph > 0 { "java" } else { lang.trim_end_matches("-manifest") };
    eprintln!("QUERY_PROBE begin lang={lang} witness_count={witnesses} graph={graph}");
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let local = fixture.path().join("local");
    let root = fixture.path().join("root");
    for dir in [&data, &local, &root.join("src"), &root.join("witness")] {
        fs::create_dir_all(dir).unwrap();
    }
    let root = root.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace = json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(&data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()})).unwrap();
    let (caller, saved, target, declaration, ext) = match lang {
        "java" => ("Caller.java","class Caller { Api api; void call(Long id){ api.run(id); } }",
            "Api.java","interface Api { void run(Long id); }","java"),
        "web" => ("caller.ts","import {run} from './api';\r\n/*🧭*/ run('x');",
            "api.ts","export function run(name: string): void {}","ts"),
        "rust" => {
            fs::write(root.join("Cargo.toml"), "[package]\nname='sample'\nversion='0.1.0'\nedition='2024'\n").unwrap();
            ("src/lib.rs","mod api;\nfn call(){api::run(1,2);}",
            "src/api.rs","pub fn run(a:i32,b:i32)->i32 {a+b}","rs")
        }
        _ => unreachable!(),
    };
    fs::write(root.join(caller), saved).unwrap();
    fs::write(root.join(target), declaration).unwrap();
    let local_web = "function run(name: string): void {}\r\n/*🧭*/ run('x');";
    if lang == "web" { fs::write(root.join("local.ts"), local_web).unwrap(); }
    for n in 0..witnesses {
        let unrelated = match ext {
            "java" => format!("package isolated; class Noise{n} {{}}"),
            "ts" => format!("export const noise{n} = {n};"),
            _ => format!("pub fn noise{n}() {{}}"),
        };
        fs::write(root.join(format!("witness/Noise{n}.{ext}")), unrelated).unwrap();
    }
    if lang == "java" {
        let symbols: String = (0..151).map(|i| format!("class Needle{i:03} {{}}\n")).collect();
        fs::write(root.join("ZTail.java"), symbols).unwrap();
    }
    for i in 0..graph {
        fs::write(root.join(format!("zzImpl{i}.java")),
            format!("class Impl{i} implements Api {{ public void run(Long id) {{}} }}")).unwrap();
    }
    if manifest {
        fs::write(root.join("Padding.java"), format!("//{}", "x".repeat(2_000_001))).unwrap();
    }
    lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let cold_start = Instant::now();
    let mut page = indexing::dispatch(&scope, "indexStart", None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(if graph > 0 { 240 } else { 15 });
    // The production controller schedules a new pass on invalidation only.
    // Count the lost pass and debounce within the same cold-start deadline.
    while matches!(page["phase"].as_str(), Some("scanning" | "indexing" | "invalidated")) {
        if page["phase"] == "invalidated" {
            assert!(Instant::now() < deadline, "coverage failed to converge: {page}");
            eprintln!("QUERY_REVOKED epoch={} cold_ms={} status={page}",scope.epoch.load(Ordering::Acquire),cold_start.elapsed().as_millis());
            std::thread::sleep(Duration::from_millis(750));
            page = indexing::dispatch(&scope, "indexStart", None).unwrap();
            continue;
        }
        assert!(Instant::now() < deadline, "{page}");
        std::thread::sleep(Duration::from_millis(10));
        page = indexing::dispatch(&scope, "indexStatus", None).unwrap();
    }
    assert!(Instant::now() < deadline);
    assert_eq!(page["phase"], "ready", "{page}");
    eprintln!("QUERY_READY epoch={} total_ms={} status={page}", scope.epoch.load(Ordering::Acquire), cold_start.elapsed().as_millis());
    assert_eq!(page["indexed"], page["planned"]);
    assert!(page["indexed"].as_u64().unwrap() >= witnesses as u64 + 2);
    assert!(page["databaseBytes"].as_u64().unwrap() > 0);
    let path = display_path(&root.join(caller));
    let dest = display_path(&root.join(target));
    let pos = |s: &str| hyper_lsp_core::position(s, s.rfind("run(").unwrap()+2).unwrap();
    let edited = format!("{saved}\n// unsaved");
    let mut sweeps = Vec::new();
    for (phase, source, version) in [
        ("first",saved,1), ("hot",saved,1),
        ("draft",edited.as_str(),2), ("draft_hot",edited.as_str(),2),
    ] {
        if phase == "draft" {
            scope.synchronize(json!({"revision":1,"alive":["caller"],"changes":[{
                "path":path,"docId":"caller","bufferVersion":version,"text":source
            }]})).unwrap();
        }
        let ticket = scope.cancel();
        let epoch = scope.epoch.load(Ordering::Acquire);
        let (answer, n) = measure(&format!("{lang}/{phase}/definition"), ||
            scope.query(ticket,json!({"op":"definition","includeCandidates":false,
                "path":path,"source":source,"position":pos(source)}),&Windows::default(),None));
        let answer = answer.unwrap();
        assert_eq!(answer["path"], dest, "{answer}");
        assert_eq!(answer["range"]["start"],json!(hyper_lsp_core::position(declaration,declaration.find("run(").unwrap()).unwrap()));
        if n >= witnesses { sweeps.push((phase,"definition")); }
        let (proof, n) = measure(&format!("{lang}/{phase}/confirm"), ||
            scope.confirm(ticket,&json!({"op":"confirm","path":dest,"epoch":epoch})));
        assert_eq!(proof.unwrap(),true);
        if n >= witnesses { sweeps.push((phase,"confirm")); }
        let (file,text,id,v) = if lang == "web" {
            (display_path(&root.join("local.ts")),local_web,"local",1)
        } else { (path.clone(),source,"caller",version) };
        let (completion,n) = measure(&format!("{lang}/{phase}/completion"), ||
            scope.editor_query(scope.request.load(Ordering::Acquire),json!({"op":"editor","path":file,
                "request":{"path":file,"requestId":"query","docId":id,"bufferVersion":v,
                "text":text,"action":{"op":"completion","position":pos(text)}}}),&Windows::default()));
        let result = completion.unwrap();
        assert!(result["items"].as_array().unwrap().iter().any(|item| {
            item["replace"]["expected"]=="run" && item["replace"]["insert"]=="run"
        }),"{result}");
        if n >= witnesses { sweeps.push((phase,"completion")); }
    }
    assert_eq!(scope.cache.lock().unwrap().inventory.is_some(), manifest);
    if graph > 0 {
        let ticket = scope.cancel();
        let (hits,n) = measure("java/implementation",|| scope.query(ticket,json!({
            "op":"implementation", "path":dest,"source":declaration,
            "position":pos(declaration)
        }), &Windows::default(), None));
        if n >= witnesses { sweeps.push(("first","implementation")); }
        let hits = hits.unwrap();
        assert_eq!(hits["complete"],true,"{hits}");
        let actual = hits["items"].as_array().unwrap().iter().map(|row| {
            assert_eq!(row["exact"],true,"{row}");
            row["path"].as_str().unwrap().to_owned()
        }).collect::<BTreeSet<_>>();
        let expected = (0..graph).map(|i|display_path(&root.join(format!("zzImpl{i}.java")))).collect::<BTreeSet<_>>();
        assert_eq!(actual,expected);
        eprintln!("QUERY_PROBE graph={graph} targets=ok");
        watch_start(&root, 17);
    }
    let mut stale = false;
    if lang == "java" {
        let seq = scope.cancel();
        let search = |input| scope.query(seq,input,&Windows::default(),None).unwrap();
        let (page,first_cost) = measure("java/symbols",|| {
            let first = search(json!({"op":"symbolsFirst","query":"Needle"}));
            if first["continuation"].is_number() {
                search(json!({"op":"symbolsRest","query":"Needle","epoch":first["epoch"],"continuation":seq}))
            } else { first }
        });
        assert_eq!(page["total"],151);
        let (tail,last_cost) = measure("java/symbols_tail",|| search(json!({"op":"symbolsPage","query":"Needle",
            "offset":150,"epoch":page["epoch"],"ticket":seq})));
        assert_eq!(tail["items"].as_array().unwrap().len(),1);
        assert_eq!(page["complete"],true);
        assert_eq!(tail["complete"],true);
        let names = [&page, &tail].into_iter().flat_map(|p|p["items"].as_array().unwrap())
            .map(|i| i["name"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        let expected = (0..151).map(|i|format!("Needle{i:03}")).collect::<Vec<_>>();
        assert_eq!(names,expected);
        if graph > 0 {
            let (back,back_cost) = measure("java/symbols_back",|| search(json!({"op":"symbolsPage",
                "query":"Needle","offset":0,"epoch":page["epoch"],"ticket":seq})));
            assert_eq!(back["items"],page["items"]);
            for (phase, cost) in [("symbols", first_cost), ("tail", last_cost), ("back", back_cost)] {
                if cost >= witnesses { sweeps.push((phase,"ordered_symbols")); }
            }
            eprintln!("QUERY_PROBE ordered_pages=ok graph={graph} witnesses={witnesses}");
            watch_end(Some(17));
            let target = root.join("ZTail.java");
            let updated = fs::read_to_string(&target).unwrap().replace("Needle000","Needle999");
            fs::write(&target, updated).unwrap();
            let repeat = || scope.query(scope.cancel(),json!({"op":"symbolsFirst","query":"Needle"}),
                &Windows::default(),None);
            let (after,_) = measure("java/lost_watch",repeat);
            stale = after.is_ok_and(|p| p["complete"]==true && p["items"]==page["items"]);
            changed(&[target]);
            let (fresh,_) = measure("java/explicit_invalidation",|| {
                let mut first = repeat().unwrap();
                if first["continuation"].is_number() {
                    let seq = first["continuation"].as_u64().unwrap();
                    first = scope.query(seq,json!({"op":"symbolsRest","query":"Needle",
                        "epoch":first["epoch"],"continuation":seq}),&Windows::default(),None).unwrap();
                }
                first
            });
            assert_eq!(fresh["total"],151);
            assert_eq!(fresh["complete"],true);
            assert!(!fresh["items"].as_array().unwrap().iter().any(|r| r["name"]=="Needle000"));
            eprintln!("QUERY_PROBE stale_complete={stale} explicit_invalidation=ok");
        }
    }
    eprintln!("QUERY_PROBE {lang} manifest={manifest} truth=ok sweeps={sweeps:?}");
    assert!(!stale && sweeps.is_empty(),"stale_complete={stale} sweeps={sweeps:?}");
}
