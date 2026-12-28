//! Test-process-only measurements. No paths, document text or project names in receipts.
use super::*;
use std::{collections::BTreeSet, fs};

static FRAME: Mutex<Option<Frame>> = Mutex::new(None);

#[derive(Default)]
pub(crate) struct Frame {
    pub(crate) metadata: usize,
    pub(crate) entries: usize,
    pub(crate) enumerated: usize,
    pub(crate) catalog: usize,
    directories: BTreeSet<PathBuf>,
    unique: BTreeSet<PathBuf>,
    unrelated: BTreeSet<PathBuf>,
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
    let value = action();
    let m = FRAME.lock().unwrap().take().unwrap();
    let (after, manifest) = totals(&scope);
    eprintln!("QUERY_PROBE {label} manifest={manifest} dirs={} entries={} catalog={} metadata={} inventoryVisits={} reads={} bytes={} unique={} witness={} streamSHA={} streamSHABytes={} [Java,Web,Rust,hits,misses,writes]={before:?}->{after:?}",
        m.directories.len(),m.entries,m.catalog,m.metadata,m.enumerated,m.reads,m.bytes,
        m.unique.len(),m.unrelated.len(),m.hashes,m.hashed);
    (value, m.unrelated.len())
}

const WITNESSES: usize = 33;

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
    let manifest = lang.ends_with("-manifest");
    let lang = lang.trim_end_matches("-manifest");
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
    for n in 0..WITNESSES {
        let unrelated = match ext {
            "java" => format!("package isolated; class Noise{n} {{}}"),
            "ts" => format!("export const noise{n} = {n};"),
            _ => format!("pub fn noise{n}() {{}}"),
        };
        fs::write(root.join(format!("witness/Noise{n}.{ext}")), unrelated).unwrap();
    }
    if lang == "java" {
        let symbols: String = (0..151).map(|i| format!("class Needle{i} {{}}\n")).collect();
        fs::write(root.join("ZTail.java"), symbols).unwrap();
    }
    if manifest {
        fs::write(root.join("Padding.java"), format!("//{}", "x".repeat(2_000_001))).unwrap();
    }
    lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let mut page = indexing::dispatch(&scope, "indexStart", None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while matches!(page["phase"].as_str(), Some("scanning" | "indexing")) {
        assert!(Instant::now() < deadline, "{page}");
        std::thread::sleep(Duration::from_millis(10));
        page = indexing::dispatch(&scope, "indexStatus", None).unwrap();
    }
    assert_eq!(page["phase"], "ready", "{page}");
    assert_eq!(page["indexed"], page["planned"]);
    assert!(page["indexed"].as_u64().unwrap() >= WITNESSES as u64 + 2);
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
        if n == WITNESSES { sweeps.push((phase,"definition")); }
        let (proof, n) = measure(&format!("{lang}/{phase}/confirm"), ||
            scope.confirm(ticket,&json!({"op":"confirm","path":dest,"epoch":epoch})));
        assert_eq!(proof.unwrap(),true);
        if n == WITNESSES { sweeps.push((phase,"confirm")); }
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
        if n == WITNESSES { sweeps.push((phase,"completion")); }
    }
    assert_eq!(scope.cache.lock().unwrap().inventory.is_some(), manifest);
    if lang == "java" {
        let seq = scope.cancel();
        let search = |input| scope.query(seq,input,&Windows::default(),None).unwrap();
        let (page,_) = measure("java/symbols",|| {
            let first = search(json!({"op":"symbolsFirst","query":"Needle"}));
            if first["continuation"].is_number() {
                search(json!({"op":"symbolsRest","query":"Needle","epoch":first["epoch"],"continuation":seq}))
            } else { first }
        });
        assert_eq!(page["total"],151);
        let (tail,_) = measure("java/symbols_tail",|| search(json!({"op":"symbolsPage","query":"Needle",
            "offset":150,"epoch":page["epoch"],"ticket":seq})));
        assert_eq!(tail["items"].as_array().unwrap().len(),1);
        let names = [&page, &tail].into_iter().flat_map(|p|p["items"].as_array().unwrap())
            .map(|i| i["name"].as_str().unwrap()).collect::<BTreeSet<_>>();
        for i in 0..151 { assert!(names.contains(format!("Needle{i}").as_str())); }
    }
    eprintln!("QUERY_PROBE {lang} manifest={manifest} truth=ok sweeps={sweeps:?}");
    assert!(sweeps.is_empty(),"read every unrelated file: {sweeps:?}");
}
