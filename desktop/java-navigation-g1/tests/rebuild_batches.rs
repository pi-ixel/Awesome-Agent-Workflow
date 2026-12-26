#![cfg(windows)]
use desktop_java_g1::{Files, Language, domain::Domain};
use hyper_lsp_core::{Budget, Cancellation, Error};
use std::{fs, sync::Arc, time::Instant};
const TOTAL: usize = 10274;
fn example(i: usize) -> (String, Arc<str>, usize) {
    let (file, src, k) = if i < 3608 {
        (
            format!("p/C{i}.java"),
            format!("package p; public class C{i} {{}}"),
            0,
        )
    } else if i < 6942 {
        (
            format!("web/w{i}.ts"),
            format!("export const value{i} = {i}"),
            1,
        )
    } else if i == 6942 {
        (
            "src/lib.rs".into(),
            (0..33).map(|n| format!("pub mod g{n};\n")).collect(),
            2,
        )
    } else if i < 6976 {
        let g = i - 6943;
        (
            format!("src/g{g}/mod.rs"),
            (6976..TOTAL)
                .filter(|n| (n - 6976) / 100 == g)
                .map(|n| format!("pub mod m{n};\n"))
                .collect(),
            2,
        )
    } else {
        let g = (i - 6976) / 100;
        (format!("src/g{g}/m{i}.rs"), format!("pub struct T{i};"), 2)
    };
    (file, src.into(), k)
}

fn classify(n: &str) -> Option<Language> {
    if n.ends_with(".java") {
        Some(Language::Java)
    } else if n.ends_with(".ts") {
        Some(Language::Web)
    } else if n.ends_with(".rs") || n == "Cargo.toml" {
        Some(Language::Rust)
    } else {
        None
    }
}
fn fixture(n: usize) -> (std::path::PathBuf, Vec<String>) {
    let root = std::env::temp_dir().join(format!(
        "aaw-batch-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&root).unwrap();
    let mut names = vec![];
    for i in 0..n {
        let (name, text, _) = example(i);
        let p = root.join(&name);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, text.as_bytes()).unwrap();
        names.push(name)
    }
    if n == TOTAL {
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname='fixture'\nversion='0.1.0'\n",
        )
        .unwrap();
        names.push("Cargo.toml".into());
    }
    (root, names)
}
#[test]
fn bounded_modes() {
    let (root, names) = fixture(258);
    let budget = Arc::new(Budget::new(100_000_000));
    let open = || Domain::open(&root, "S", budget.clone(), None).unwrap();
    let token = Cancellation::default();
    let r = open()
        .rebuild_saved(
            "session",
            &names,
            &Files::new(),
            classify,
            &budget,
            &token,
            || true,
        )
        .unwrap();
    assert_eq!(
        (r.analyzed, r.indexed, r.batches, r.peak, r.complete()),
        (258, 0, 2, 256, false)
    );
    let counter = std::cell::Cell::new(0);
    let stale = open().rebuild_saved(
        "session",
        &names,
        &Files::new(),
        classify,
        &budget,
        &token,
        || {
            counter.set(counter.get() + 1);
            counter.get() < 4
        },
    );
    assert!(matches!(stale, Err(Error::Stale)));
    token.cancel();
    assert!(matches!(
        open().rebuild_saved(
            "session",
            &names,
            &Files::new(),
            classify,
            &budget,
            &token,
            || true
        ),
        Err(Error::Cancelled)
    ));
    assert_eq!(budget.in_use(), 0);
    fs::remove_dir_all(root).unwrap();
}
#[test]
fn persistent_restart() {
    restart(512);
}
#[test]
#[ignore = "10k Windows integration gate"]
fn large_restart() {
    restart(TOTAL);
}
fn restart(size: usize) {
    let (root, names) = fixture(size);
    let (cache, _) = fixture(0);
    let budget = Arc::new(Budget::new(100_000_000));
    let mut cold = std::time::Duration::ZERO;
    for i in 0..3 {
        if i == 2 {
            fs::write(
                root.join(&names[if size == TOTAL { 4001 } else { 401 }]),
                if size == TOTAL {
                    "export const updated=1"
                } else {
                    "package p; class Updated {}"
                },
            )
            .unwrap();
        }
        let t = Instant::now();
        let d = Domain::open(&root, "fixture-v1", budget.clone(), Some(&cache)).unwrap();
        let r = d
            .rebuild_saved(
                "S1",
                &names,
                &Files::new(),
                classify,
                &budget,
                &Cancellation::default(),
                || true,
            )
            .unwrap();
        println!(
            "phase {i} {r:?} peak={} time={:?}",
            budget.peak(),
            t.elapsed()
        );
        if i == 0 {
            cold = t.elapsed();
        }
        assert_eq!(r.batches, size.div_ceil(256));
        assert_eq!(r.peak, 256);
        assert_eq!(r.indexed, size);
        assert!(r.complete());
        assert_eq!(budget.in_use(), 0);
        assert_eq!(
            r.parses,
            if size == TOTAL {
                [[3608, 3334, 3332], [0, 0, 0], [0, 1, 0]][i]
            } else {
                [[size, 0, 0], [0, 0, 0], [1, 0, 0]][i]
            }
        );
    }
    fs::remove_dir_all(cache).unwrap();
    if size == TOTAL {
        assert!(cold.as_secs_f64() <= 20.0, "cold 10k exceeded 20 s");
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn skipped_sources_and_mid_batch_cancel_never_complete() {
    let (root, names) = fixture(260);
    let (cache, _) = fixture(0);
    let b = Arc::new(Budget::new(100_000_000));
    let open = || Domain::open(&root, "fixture-guards", b.clone(), Some(&cache)).unwrap();
    let token = Cancellation::default();
    let mut dirty = Files::new();
    dirty.insert(names[257].clone(), "class SecretDraft {}".into());
    fs::write(root.join(&names[258]), vec![b'x'; 512 * 1024 + 1]).unwrap();
    let mut inventory = names.clone();
    inventory.push("../escape.java".into());
    inventory.push("p/absent.java".into());
    let r = open()
        .rebuild_saved("session", &inventory, &dirty, classify, &b, &token, || true)
        .unwrap();
    assert_eq!(
        (r.planned, r.analyzed, r.indexed, r.complete()),
        (262, 258, 258, false)
    );
    let calls = std::cell::Cell::new(0);
    let result = open().rebuild_saved("session", &names, &dirty, classify, &b, &token, || {
        calls.set(calls.get() + 1);
        if calls.get() == 3 {
            token.cancel();
        }
        true
    });
    assert!(matches!(result, Err(Error::Cancelled)));
    assert_eq!(b.in_use(), 0);
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(cache).unwrap();
}

#[test]
fn failed_persistence_does_not_count_memory_hits_and_recovers() {
    let (root, names) = fixture(65);
    let (cache, _) = fixture(0);
    let budget = Arc::new(Budget::new(100_000_000));
    let open = || Domain::open(&root, "write-failure", budget.clone(), Some(&cache)).unwrap();
    let mut domain = open();
    let token = Cancellation::default();
    let (name, text, _) = example(0);
    domain
        .save(Language::Java, &Files::from([(name.clone(), text.clone())]))
        .unwrap();
    let db_path = cache.join("index-v1.sqlite");
    // Fail one URI, leaving the remaining transactions writable.
    rusqlite::Connection::open(&db_path)
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_one BEFORE INSERT ON shared_facts_v1
         WHEN NEW.uri LIKE '%/C0.java' BEGIN SELECT RAISE(ABORT,'test fault'); END;",
        )
        .unwrap();
    let session = domain.session("query").unwrap();
    let w = domain.bind(Language::Java, "query", session, None).unwrap();
    for _ in 0..2 {
        assert!(
            !w.outline(&name, &text, None, &|| 1, &token)
                .unwrap()
                .unwrap()
                .items
                .is_empty()
        );
    }
    assert_eq!(domain.parses(), [1, 0, 0]);
    assert_eq!(domain.stats().unwrap().2, 0);
    let rebuild = |d: Domain| {
        d.rebuild_saved(
            "rebuild",
            &names,
            &Files::new(),
            classify,
            &budget,
            &token,
            || true,
        )
    };
    assert!(matches!(rebuild(domain), Err(Error::Conflict)));
    drop(w);
    let partial = rebuild(open()).unwrap();
    assert!(!partial.complete() && partial.limited);
    assert_eq!(partial.indexed, 33);
    rusqlite::Connection::open(&db_path)
        .unwrap()
        .execute_batch("DROP TRIGGER fail_one;")
        .unwrap();
    let repaired = rebuild(open()).unwrap();
    assert!(repaired.complete());
    assert_eq!(repaired.indexed, 65);
    let warm = rebuild(open()).unwrap();
    assert!(warm.complete());
    assert_eq!(warm.parses, [0; 3]);
    assert_eq!(budget.in_use(), 0);
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(cache).unwrap();
}
