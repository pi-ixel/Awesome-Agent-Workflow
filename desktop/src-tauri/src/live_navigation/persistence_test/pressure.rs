use super::*;
use std::fs;

fn wait_index(scope: &Arc<Scope>) -> Value {
    let start = Instant::now();
    let mut page = indexing::dispatch(scope, "indexStart", None).unwrap();
    let mut indexed = 0;
    while matches!(page["phase"].as_str(), Some("scanning" | "indexing")) {
        assert!(start.elapsed() < Duration::from_secs(90), "{page}");
        let n = page["indexed"].as_u64().unwrap();
        assert!(n >= indexed);
        indexed = n;
        std::thread::sleep(Duration::from_millis(10));
        page = indexing::dispatch(scope, "indexStatus", None).unwrap();
    }
    eprintln!("pressure index {page}");
    page
}

fn query(scope: &Scope, op: &str, file: &str, source: &str, at: &str) -> Result<Value> {
    let position = hyper_lsp_core::position(source, source.rfind(at).unwrap() + 1).unwrap();
    let start = Instant::now();
    let reply = scope.query(
        scope.cancel(),
        json!({
            "op":op, "path":display_path(&scope.root.join(file)),
            "source":source,"position":position
        }),
        &Windows::default(),
        None,
    );
    let elapsed = start.elapsed();
    eprintln!("pressure {op} us={}", elapsed.as_micros());
    assert!(elapsed <= Duration::from_millis(500), "{op}: {elapsed:?}");
    reply
}

// Each lane runs in its own test process, with an ephemeral profile. The
// candidate lane uses Desktop's production initializer, never a test override.
#[test]
#[ignore = "Windows Release only; run in isolation via verify-navigation-pressure.ps1"]
fn navigation_pressure() {
    let control = match std::env::var("AAW_PRESSURE_LANE").unwrap().as_str() {
        "control" => true,
        "candidate" => false,
        _ => panic!("unknown lane"),
    };
    assert!(BUDGET.get().is_none());
    if control {
        assert!(BUDGET.set(Arc::new(Budget::new(100_000_000))).is_ok());
    }
    let tmp = tempfile::tempdir().unwrap();
    let host = tmp.path().join("host");
    let local = tmp.path().join("local");
    let root = tmp.path().join("project");
    let other = tmp.path().join("second");
    for dir in [&host, &local, &root, &other] {
        fs::create_dir(dir).unwrap();
    }
    let root = root.canonicalize().unwrap();
    let other = other.canonicalize().unwrap();
    let first = display_path(&root);
    let second = display_path(&other);
    let preferences = json!({"version":1,"recent":[{"path":first},{"path":second}],
        "favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &host.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":preferences.to_string()}),
    )
    .unwrap();
    let service = "export interface Api {}\nexport function getUser() {}";
    let client = "import type { Api } from './service';\nexport class Live implements Api {}";
    let caller = "import { getUser } from './service';\ngetUser();";
    for dir in [&root, &other] {
        fs::create_dir(dir.join("vendor")).unwrap();
        for (name, text) in [
            ("service.ts", service),
            ("manual.min.js", "export function manual() {}"),
            ("client.ts", client),
            ("caller.ts", caller),
            (
                "vendor/bundle.min.js",
                "export const onlyTextSearch1099 = 1;",
            ),
        ] {
            fs::write(dir.join(name), text).unwrap();
        }
    }
    // This ordinary module contains an additional real match in both directions.
    let mut body = format!("{caller}\n{client}\n");
    for i in 0..26000 {
        use std::fmt::Write;
        writeln!(body,"export function order{i}(price:number,qty:number,discount:number):number {{const total=price*qty; return Math.max(0,total-discount);}}").unwrap();
    }
    let dense = root.join("orders.ts");
    // Same byte length, single line, low token density. A data-bearing
    // handwritten module must not inherit the refusal of orders.ts.
    let head = "export const catalog = '";
    let tail = "'; export function lookup(i:number) { return catalog[i]; }";
    let catalog = format!(
        "{head}{}{tail}",
        "x".repeat(body.len() - head.len() - tail.len())
    );
    assert_eq!(catalog.len(), body.len());
    fs::write(root.join("catalog.ts"), catalog).unwrap();
    fs::write(&dense, body).unwrap();
    settings::set_mask(15);
    lifecycle::set_profile(&host, &local);
    let open = |project: &str| {
        bind(
            host.clone(),
            json!({"root":project,"project":project,"related":[]}),
        )
        .unwrap();
        active().unwrap()
    };
    let finish = monitor();
    let scope = open(&first);
    let page = wait_index(&scope);
    assert_eq!(page["phase"], "partial");
    assert_eq!(page["planned"], 6);
    assert_eq!(page["indexed"], 5);
    assert_eq!(page["analyzed"], 5);
    assert_eq!(page["memoryDeferred"], 1);
    let budget = BUDGET.get().unwrap();
    let denied = budget.denials();
    assert_eq!(wait_index(&scope), page);
    assert_eq!(budget.denials(), denied);
    let manual = query(
        &scope,
        "documentSymbol",
        "manual.min.js",
        "export function manual() {}",
        "manual",
    )
    .unwrap();
    assert!(
        manual["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["name"] == "manual")
    );
    let seq = scope.cancel();
    let windows = Windows::default();
    let text = |v| scope.text_query(seq, v, &windows).unwrap();
    let mut result =
        text(json!({"op":"text","query":"onlyTextSearch1099","id":"find","extensions":"js"}));
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if result["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["path"] == display_path(&root.join("vendor/bundle.min.js")))
        {
            break;
        }
        assert!(
            result["done"] != true && Instant::now() < deadline,
            "{result}"
        );
        std::thread::sleep(Duration::from_millis(10));
        result = text(json!({"op":"textPage","id":"find"}));
    }
    let definition = query(&scope, "definition", "caller.ts", caller, "getUser").unwrap();
    assert_eq!(definition["path"], display_path(&root.join("service.ts")));
    let counts = || {
        (
            budget.denials(),
            scope
                .cache
                .lock()
                .unwrap()
                .domain
                .as_ref()
                .map(|(d, _)| d.parses()),
        )
    };
    for (op, token, destination) in [
        ("references", "getUser", "caller.ts"),
        ("implementation", "Api", "client.ts"),
    ] {
        for attempt in 0..2 {
            let before = counts();
            let reply = query(&scope, op, "service.ts", service, token).unwrap();
            assert_eq!(reply["complete"], false, "{reply}");
            assert!(
                reply["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r["path"] == display_path(&root.join(destination))),
                "{reply}"
            );
            if attempt == 1 {
                assert_eq!(
                    counts(),
                    before,
                    "{op} repeated parsing or budget rejection"
                );
            }
        }
    }
    // Today the dispatch table does not expose a symbol rename operation.
    for op in ["prepareRename", "rename"] {
        assert_eq!(
            query(&scope, op, "service.ts", service, "getUser").unwrap_err(),
            "无效操作"
        );
    }
    assert_eq!(
        fs::read_to_string(root.join("service.ts")).unwrap(),
        service
    );
    assert_eq!(fs::read_to_string(root.join("caller.ts")).unwrap(), caller);
    assert_eq!(
        indexing::dispatch(&scope, "indexStatus", None).unwrap(),
        page
    );
    let draft = format!("// unsaved\n{caller}");
    scope.synchronize(json!({"revision":1,"alive":["doc"],"changes":[{
        "docId":"doc","path":display_path(&root.join("caller.ts")),"bufferVersion":1,"text":draft
    }]})).unwrap();
    let hit = query(&scope, "definition", "caller.ts", &draft, "getUser").unwrap();
    assert_eq!(hit["path"], display_path(&root.join("service.ts")));
    assert_eq!(fs::read_to_string(root.join("caller.ts")).unwrap(), caller);
    scope
        .synchronize(json!({"revision":2,"alive":[],"changes":[]}))
        .unwrap();
    fs::write(&dense, "export const recovered = 1;").unwrap();
    changed(std::slice::from_ref(&dense));
    let fixed = wait_index(&scope);
    assert_eq!(fixed["phase"], "ready", "{fixed}");
    assert_eq!(fixed["indexed"], 6);
    assert_eq!(fixed["memoryDeferred"], 0);
    let target = query(&scope, "definition", "caller.ts", caller, "getUser").unwrap();
    assert_eq!(target["path"], display_path(&root.join("service.ts")));
    assert_eq!(target["range"]["start"]["line"], 1);
    let bundle = query(
        &scope,
        "documentSymbol",
        "vendor/bundle.min.js",
        "export const onlyTextSearch1099 = 1;",
        "onlyTextSearch1099",
    )
    .unwrap();
    assert!(
        bundle["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["name"] == "onlyTextSearch1099")
    );
    fs::write(
        other.join("payload.ts"),
        format!("export const data = 1;{}", " ".repeat(800_000)),
    )
    .unwrap();
    let next = open(&second);
    assert!(indexing::dispatch(&scope, "indexStatus", None).is_err());
    drop(scope);
    // Keep another user's lease through the entire first attempt. Release only
    // after the worker publishes deferred work, without starting a new scan.
    let expected = if control { 100_000_000 } else { 200_000_000 };
    let held = budget
        .admit(expected - budget.in_use() - 1_000_000)
        .unwrap();
    let connection = budget.admit(1_000_000).unwrap();
    let denied = budget.denials();
    indexing::dispatch(&next, "indexStart", None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while budget.denials() == denied {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(1));
    }
    drop(connection);
    let before = loop {
        let page = indexing::dispatch(&next, "indexStatus", None).unwrap();
        if page["memoryDeferred"].as_u64().unwrap() > 0 {
            break page;
        }
        assert!(Instant::now() < deadline, "{page}");
        std::thread::sleep(Duration::from_millis(1));
    };
    drop(held);
    loop {
        let page = indexing::dispatch(&next, "indexStatus", None).unwrap();
        assert_eq!(page["catalogEpoch"], before["catalogEpoch"]);
        if page["phase"] == "ready" {
            assert_eq!(page["indexed"], 5);
            assert_eq!(page["memoryDeferred"], 0);
            break;
        }
        assert!(
            page["phase"] == "indexing" && Instant::now() < deadline,
            "{page}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let hit = query(&next, "definition", "caller.ts", caller, "getUser").unwrap();
    assert_eq!(hit["path"], display_path(&other.join("service.ts")));
    drop(next);
    shutdown();
    let end = Instant::now() + Duration::from_secs(5);
    while !released() && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(released());
    assert!(budget.admit(expected).is_ok());
    assert!(matches!(
        budget.admit(expected + 1),
        Err(hyper_lsp_core::AdmissionFailure::ExceedsCapacity)
    ));
    finish();
}

// Native test host only. Desktop with WebView needs separate measurement.
fn monitor() -> impl FnOnce() {
    let base = memory::tree_pws().unwrap();
    let (stop, rx) = std::sync::mpsc::channel::<()>();
    let handle = std::thread::spawn(move || {
        let mut peak = base;
        loop {
            peak = peak.max(memory::tree_pws().unwrap());
            if !matches!(
                rx.recv_timeout(Duration::from_millis(10)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            ) {
                return peak;
            }
        }
    });
    move || {
        drop(stop);
        let delta = handle.join().unwrap() - base;
        eprintln!("native tree sampled peak delta bytes={delta}");
        assert!(delta <= 200_000_000);
    }
}

#[test]
#[ignore = "Isolated Windows Release fixture"]
fn saved_project_replay() {
    let root = PathBuf::from(std::env::var_os("AAW_PRESSURE_ROOT").unwrap())
        .canonicalize()
        .unwrap();
    let fixture = std::env::var("AAW_PRESSURE_FIXTURE").unwrap();
    let manifest = fs::read_to_string(std::env::var_os("AAW_PRESSURE_LIST").unwrap()).unwrap();
    let mut names = Vec::new();
    let mut seen = std::collections::HashSet::new();
    settings::set_mask(15);
    for name in manifest.lines() {
        assert!(
            Path::new(name)
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
        );
        assert!(seen.insert(name.to_lowercase()));
        let file = root.join(name);
        assert!(file.is_file() && file.canonicalize().unwrap().starts_with(&root));
        if vendor_bundle(name) {
            assert!(language(name).is_some());
            continue;
        }
        assert!(language(name).is_some());
        names.push(name.to_owned());
    }
    match fixture.as_str() {
        "aaw" => assert_eq!((seen.len(), names.len()), (2498, 2495)),
        "rust" => assert!(
            root.join("Cargo.toml").is_file()
                && !names.is_empty()
                && names.iter().all(|n| n.ends_with(".rs"))
        ),
        "hadoop" => assert!(names.len() >= 10000 && names.iter().all(|n| n.ends_with(".java"))),
        _ => panic!("unknown fixture"),
    }
    names.sort_by_key(|n| {
        (
            n.matches('/').count(),
            n.to_lowercase().replace('/', "\x01"),
        )
    });
    let cache = tempfile::tempdir().unwrap();
    let capacity = match std::env::var("AAW_PRESSURE_LANE").unwrap().as_str() {
        "control" => 100_000_000,
        "candidate" => 200_000_000,
        _ => panic!("unknown lane"),
    };
    let budget = Arc::new(Budget::new(capacity));
    let finish = monitor();
    for phase in ["cold", "reopen"] {
        let start = Instant::now();
        let mut d = Domain::open(&root, "pressure", budget.clone(), Some(cache.path())).unwrap();
        let mut limited = 0;
        for batch in names.chunks(32) {
            let mut inputs = batch.to_vec();
            if fixture == "rust" {
                inputs.push("Cargo.toml".into());
            }
            let r = d
                .index_saved_batch(
                    "job",
                    &inputs,
                    language,
                    &budget,
                    &Cancellation::default(),
                    || true,
                )
                .unwrap();
            assert!(r.persistent && r.storage_failure.is_none());
            assert_eq!(
                (r.analyzed, r.indexed, r.planned, r.memory_deferred),
                (batch.len(), batch.len(), batch.len(), 0)
            );
            if r.limited {
                assert!(
                    fixture == "aaw"
                        && !root.join("Cargo.toml").exists()
                        && batch.iter().any(|n| n.ends_with(".rs"))
                );
                limited += 1;
            } else {
                assert!(r.complete());
            }
        }
        let (hits, _, writes) = d.stats().unwrap();
        eprintln!(
            "{fixture} {phase} selected={} limited_batches={limited} hits={hits} writes={writes} parses={:?} elapsed={:?}",
            names.len(),
            d.parses(),
            start.elapsed()
        );
        if phase == "reopen" {
            assert_eq!((hits, writes), (names.len() as u64, 0));
            assert_eq!(d.parses(), [0; 3]);
        }
        drop(d);
        assert_eq!(budget.in_use(), 0);
    }
    finish();
}
