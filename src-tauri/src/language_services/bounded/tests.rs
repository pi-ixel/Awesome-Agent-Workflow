use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[test]
fn disk_source_over_two_megabytes_checks_cancellation_between_chunks() {
    use std::io::Write;
    let root = std::env::temp_dir().canonicalize().unwrap();
    let name = format!(
        "aaw-symbols-{}-{}.ts",
        std::process::id(),
        super::super::nonce()
    );
    let path = root.join(&name);
    let mut out = std::fs::File::create_new(&path).unwrap();
    out.write_all(&vec![b' '; 2_000_001]).unwrap();
    out.write_all(b"\nexport function Needle() {}").unwrap();
    drop(out);
    let budget = Budget::new(100_000_000);
    let scan = Scan {
        root: &root,
        session: "test",
        query: "Needle",
        dirty: &Files::new(),
        budget: &budget,
    };
    let calls = AtomicUsize::new(0);
    let cancelled = scan.open(&name).unwrap().read(&|_| {
        if calls.fetch_add(1, Ordering::Relaxed) >= 3 {
            Err("stop".into())
        } else {
            Ok(())
        }
    });
    let mut rows = vec![];
    let result = scan.visit(
        std::slice::from_ref(&name),
        |_| Some(Language::Web),
        |_| Ok(()),
        |p, _, _| rows.push(p),
    );
    std::fs::remove_file(&path).unwrap();
    assert_eq!(cancelled, Err(Error::Cancelled));
    result.unwrap();
    assert_eq!(rows, [name]);
    assert_eq!(budget.in_use(), 0);
}

fn run(
    dirty: &Files,
    budget: &Budget,
    guard: impl Fn(Option<Cancellation>) -> Result<(), String> + Sync,
) -> Result<(ScanReport, Vec<String>), String> {
    let root = std::env::current_dir().unwrap().canonicalize().unwrap();
    let mut rows = vec![];
    let scan = Scan {
        root: &root,
        session: "test",
        query: "Needle",
        dirty,
        budget,
    };
    let report = scan.visit_indexed(
        &dirty.keys().cloned().collect::<Vec<_>>(),
        |p| {
            Some(if p.ends_with(".java") {
                Language::Java
            } else if p.ends_with(".ts") {
                Language::Web
            } else {
                Language::Rust
            })
        },
        guard,
        |path, item, text| {
            assert!(text.contains(&item.name));
            rows.push(path);
        },
        None,
    );
    assert_eq!(budget.in_use(), 0);
    Ok((report?, rows))
}

#[test]
fn oversized_overlay_is_a_single_batch_and_the_tail_is_still_scanned() {
    let java = format!("{}\nclass Needle {{}}", " ".repeat(BYTES + 1));
    let dirty = Files::from([
        ("Big.java".into(), java.into()),
        ("Tail.java".into(), "class TailNeedle {}".into()),
        ("Tail.ts".into(), "export function Needle() {}".into()),
    ]);
    let budget = Budget::new(100_000_000);
    let (report, rows) = run(&dirty, &budget, |_| Ok(())).unwrap();
    assert_eq!(rows, ["Big.java", "Tail.java", "Tail.ts"]);
    assert_eq!(report.batches, 3);
    assert_eq!(report.budget_failures, 0);
    assert!(budget.peak() > 20_000_000);
}

#[test]
fn budget_pressure_splits_before_accounting_for_one_indivisible_source() {
    let text: Arc<str> = format!("{}\nclass Needle {{}}", " ".repeat(4_000)).into();
    let dirty = Files::from([
        ("A.java".into(), text.clone()),
        ("B.java".into(), text.clone()),
        (
            "C.java".into(),
            format!("{}class Needle {{}}", " ".repeat(100_000)).into(),
        ),
        ("D.java".into(), text),
    ]);
    let budget = Budget::new(105_000);
    let (report, rows) = run(&dirty, &budget, |_| Ok(())).unwrap();
    assert_eq!(rows, ["A.java", "B.java", "C.java", "D.java"]);
    assert_eq!(report.batches, 4);
    assert_eq!(report.skipped_files, 0);
    assert_eq!(report.budget_failures, 0);
    assert_eq!(report.over_target_batches, 1);
    assert!(report.peak_estimate > 700_000);
    assert!(budget.peak() <= 105_000);
}

#[test]
fn follows_more_than_thirty_two_pages_and_drops_leases_on_cancel() {
    let mut java = String::new();
    for i in 0..3_201 {
        java.push_str(&format!("class Needle{i} {{}}\n"));
    }
    let dirty = Files::from([("Many.java".into(), java.into())]);
    let budget = Budget::new(100_000_000);
    let (report, rows) = run(&dirty, &budget, |_| Ok(())).unwrap();
    assert_eq!(rows.len(), 3_201);
    assert_eq!(report.batches, 1);
    let pages = AtomicUsize::new(0);
    let stopped = run(&dirty, &budget, |token| {
        if let Some(token) = token
            && pages.fetch_add(1, Ordering::Relaxed) == 1
        {
            token.cancel();
        }
        Ok(())
    });
    assert!(stopped.is_err());
    assert_eq!(pages.load(Ordering::Relaxed), 2);
}

#[test]
fn rust_closure_may_span_more_than_a_batch_but_cannot_publish_a_subset() {
    let mut dirty = Files::from([
        (
            "Cargo.toml".into(),
            "[package]\nname='scan'\nversion='0.1.0'\nedition='2021'\n".into(),
        ),
        ("src/orphan.rs".into(), "pub struct Needle;".into()),
        ("src/tail.rs".into(), "pub struct Needle;".into()),
    ]);
    let mut lib = "pub mod tail;\n".to_owned();
    for i in 0..COUNT {
        lib.push_str(&format!("pub mod m{i};\n"));
        dirty.insert(format!("src/m{i}.rs"), "pub struct Nothing;".into());
    }
    dirty.insert("src/lib.rs".into(), lib.into());
    let (report, rows) = run(&dirty, &Budget::new(100_000_000), |_| Ok(())).unwrap();
    assert_eq!(rows, ["src/tail.rs"]);
    assert_eq!(report.skipped_crates, 0);
    let (report, rows) = run(&dirty, &Budget::new(150_000), |_| Ok(())).unwrap();
    assert_eq!(rows, ["src/tail.rs"]);
    assert_eq!(report.skipped_crates, 0);
    assert_eq!(report.budget_failures, 0);
    assert_eq!(report.over_target_batches, 1);
    assert!(report.peak_estimate > 150_000);
}
