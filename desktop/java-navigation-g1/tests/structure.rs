use desktop_java_g1::*;
use hyper_lsp_core::{Budget, Operation, Position};
use std::path::Path;
#[test]
fn overloads() {
    let src = "class Brand {\n  void deleteBrand(Long id) {}\n  void deleteBrand(java.util.List<Long> ids) {}\n}";
    let budget = Budget::new(100_000_000);
    let mut w = Workspace::for_scope(
        Language::Java,
        Path::new("fixture"),
        "S1",
        [("Brand.java".into(), src.into())].into(),
        &budget,
        "W1".into(),
        12,
    )
    .unwrap();
    let run = |w: &mut Workspace, text: &str| {
        w.navigate(
            "Brand.java",
            Position {
                line: 0,
                character: 0,
            },
            text,
            Operation::DocumentSymbol,
        )
    };
    assert!(run(&mut w, "stale").is_err());
    let a = run(&mut w, src).unwrap().resolve();
    let (items, full) = w.candidates(a).unwrap();
    assert!(full);
    let rows: Vec<_> = items
        .iter()
        .filter(|(_, r)| r.name == "deleteBrand")
        .map(|(_, r)| r.range.start.line)
        .collect();
    assert_eq!(rows, [1, 2]);
    let a = run(&mut w, src).unwrap().resolve();
    w.release_session("S1");
    assert!(w.candidates(a).is_err());
}

#[test]
fn other_languages() {
    for (lang, path, text) in [
        (
            Language::Web,
            "api.ts",
            "export function lookup() { return 1; }",
        ),
        (Language::Rust, "src/lib.rs", "pub fn lookup() {}"),
    ] {
        let budget = Budget::new(100_000_000);
        let mut files: Files = [(path.into(), text.into())].into();
        if lang == Language::Rust {
            files.insert(
                "Cargo.toml".into(),
                "[package]\nname='demo'\nversion='0.1.0'\nedition='2021'\n".into(),
            );
        }
        let mut w = Workspace::for_scope(
            lang,
            Path::new("fixture"),
            "S1",
            files,
            &budget,
            "W1".into(),
            12,
        )
        .unwrap();
        let a = w
            .navigate(
                path,
                Position {
                    line: 0,
                    character: 0,
                },
                text,
                Operation::DocumentSymbol,
            )
            .unwrap()
            .resolve();
        let (items, full) = w.candidates(a).unwrap();
        assert!(full);
        assert!(
            items
                .iter()
                .any(|(p, item)| p == path && item.name == "lookup" && item.range.start.line == 0)
        );
    }
}
#[test]
fn second_document_page() {
    let src = format!(
        "class Many {{\n{}\n}}",
        (1..=220)
            .map(|i| format!("void run{i}() {{}}\n"))
            .collect::<String>()
    );
    let budget = Budget::new(100_000_000);
    let mut w = Workspace::for_scope(
        Language::Java,
        Path::new("fixture"),
        "S1",
        [("Many.java".into(), src.clone().into())].into(),
        &budget,
        "W1".into(),
        12,
    )
    .unwrap();
    let mut offset = 0;
    let mut names = std::collections::HashSet::new();
    loop {
        let (answer, _, next) = w
            .navigate(
                "Many.java",
                Position {
                    line: 0,
                    character: 0,
                },
                &src,
                Operation::DocumentSymbol,
            )
            .unwrap()
            .resolve_page(offset)
            .unwrap();
        let (rows, full) = w.candidates(answer).unwrap();
        assert!(!full, "one page cannot prove the full document");
        for (_, r) in rows {
            assert!(names.insert(r.name));
        }
        let Some(cursor) = next else { break };
        offset = cursor;
    }
    assert_eq!(names.len(), 221);
    assert!(names.contains("run220"));
}

#[test]
fn bounded_document_windows_skip_no_members_and_reject_unaligned_offsets() {
    let src = format!(
        "class Many {{\n{}\n}}",
        (1..=620)
            .map(|i| format!("void run{i}() {{}}\n"))
            .collect::<String>()
    );
    let budget = Budget::new(100_000_000);
    let mut w = Workspace::attach(
        Path::new("fixture"),
        "s1",
        [("Many.java".into(), src.clone().into())].into(),
        &budget,
    )
    .unwrap();
    let window = |w: &mut Workspace, at| {
        w.navigate(
            "Many.java",
            Position {
                line: 0,
                character: 0,
            },
            &src,
            Operation::DocumentSymbol,
        )
        .unwrap()
        .resolve_page(at)
    };
    let mut names = std::collections::HashSet::new();
    for at in [0usize, 200, 400, 600] {
        let (answer, previous, next) = window(&mut w, at).unwrap();
        assert_eq!(previous, at.checked_sub(200));
        assert_eq!(next, (at < 600).then_some(at + 200));
        let (rows, full) = w.candidates(answer).unwrap();
        assert!(!full);
        assert!(rows.len() <= 200);
        for (_, item) in rows {
            assert!(names.insert(item.name));
        }
    }
    assert_eq!(names.len(), 621);
    assert!(names.contains("run620"));
    assert!(window(&mut w, 199).is_err());
    let (answer, _, _) = window(&mut w, 200).unwrap();
    w.release_session("s1");
    assert!(w.candidates(answer).is_err());
}
