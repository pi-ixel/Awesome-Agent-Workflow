//! Copied into each pinned G1 crate by replay-upgrade.ps1.
use desktop_java_g1::{Files, Language::*, domain::Domain};
use hyper_lsp_core::{Budget, Cancellation};
use std::{path::Path, sync::Arc};

fn main() {
    let mut args = std::env::args_os().skip(1);
    let root = args.next().unwrap();
    let cache = args.next().unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    let first = match args.next().unwrap().to_str().unwrap() {
        "7-10-9" | "9-15-11" | "11-33-23" => [1, 1, 1],
        "9-20-13" | "9-24-16" => [0, 1, 1],
        _ => panic!("unrecognized provider matrix"),
    };
    for expected in [first, [0, 0, 0]] {
        let mut domain = Domain::open(
            Path::new(&root),
            "g1-upgrade",
            budget.clone(),
            Some(Path::new(&cache)),
        )
        .unwrap();
        let session = domain.session("upgrade").unwrap();
        let manifest = "[package]\nname='example'\nversion='0.1.0'";
        for (lang, name, text) in [
            (Java, "Item.java", "class Item { void work() {} }"),
            (Web, "app.ts", "export class Item {}"),
            (Rust, "src/lib.rs", "pub struct Item;"),
        ] {
            let mut files: Files = [(name.to_owned(), text.into())].into();
            if lang == Rust {
                files.insert("Cargo.toml".into(), manifest.into());
            }
            domain.save(lang, &files).unwrap();
            let workspace = domain
                .bind(lang, "upgrade", session.clone(), Some(manifest))
                .unwrap();
            let outline = workspace
                .outline(name, text, None, &|| 1, &Cancellation::default())
                .unwrap()
                .unwrap();
            assert!(
                outline.items.iter().any(|v| v["name"] == "Item"),
                "{lang:?}"
            );
        }
        let stats = domain.stats().unwrap();
        println!(
            "parses={:?} hits={} misses={} writes={}",
            domain.parses(),
            stats.0,
            stats.1,
            stats.2
        );
        assert_eq!(domain.parses(), expected);
        let rebuilt = expected.into_iter().filter(|&n| n > 0).count() as u64;
        assert_eq!(stats, (3 - rebuilt, rebuilt, rebuilt));
        drop(session);
        drop(domain);
        assert_eq!(budget.in_use(), 0);
    }
}
