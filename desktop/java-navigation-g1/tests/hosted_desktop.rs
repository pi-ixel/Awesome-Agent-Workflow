use desktop_java_g1::*;
use hyper_lsp_core::{Budget, Cancellation, Position, Range};
use std::path::Path;
fn sample(lang: Language, path: &str, text: &str, more: &[(&str, &str)]) {
    let files = more
        .iter()
        .copied()
        .chain([(path, text)])
        .map(|(n, s)| (n.to_string(), s.into()))
        .collect();
    let budget = Budget::new(100_000_000);
    let w = Workspace::for_scope(lang, Path::new("."), "S", files, &budget, "W".into(), 7).unwrap();
    let cancel = Cancellation::default();
    let doc = w
        .outline(path, text, None, &|| 8, &cancel)
        .unwrap()
        .unwrap();
    assert!(!doc.items.is_empty());
    let range = Range {
        start: Position {
            line: 0,
            character: 0,
        },
        end: Position {
            line: (text.lines().count() - 1) as u32,
            character: text.lines().last().unwrap().encode_utf16().count() as u32,
        },
    };
    let links = w
        .outline(path, text, Some(range), &|| 8, &cancel)
        .unwrap()
        .unwrap();
    assert!(links.items.iter().any(|v| v["down"] == true));
    if lang == Language::Java {
        let methods: Vec<_> = doc
            .items
            .iter()
            .filter(|item| item["name"] == "deleteBrand")
            .collect();
        assert_eq!(methods.len(), 2);
        assert_ne!(methods[0]["parameters"], methods[1]["parameters"]);
        assert!(
            methods
                .iter()
                .all(|r| r["parentId"].is_string() && r["signature"].is_string())
        );
        assert!(links.items.iter().all(|v| v["relative"] != "Other.java"));
    }
    assert!(w.outline(path, "changed", None, &|| 8, &cancel).is_err());
    cancel.cancel();
    assert!(w.outline(path, text, None, &|| 8, &cancel).is_err());
}
#[test]
fn java() {
    sample(
        Language::Java,
        "Api.java",
        "package p; interface Api {\n void deleteBrand(Long id);\n\n void deleteBrand(java.util.List<Long> ids);\n}",
        &[
            (
                "A.java",
                "package p; class A implements Api {public void deleteBrand(Long id){} public void deleteBrand(java.util.List<Long> ids){} }",
            ),
            (
                "Other.java",
                "package q; interface Api {void deleteBrand(Long id);} class X implements Api {public void deleteBrand(Long id){}}",
            ),
        ],
    );
}
#[test]
fn web() {
    sample(
        Language::Web,
        "api.ts",
        "interface I {}\nclass A implements I {}\nclass B implements I {}",
        &[],
    );
}
#[test]
fn rust() {
    sample(
        Language::Rust,
        "src/lib.rs",
        "pub trait Read {fn read(&self);}\nstruct S;\nimpl Read for S {fn read(&self){} }",
        &[("Cargo.toml", "[package]\nname='demo'\nversion='0.1.0'")],
    );
}
fn workspace(lang: Language, path: &str, text: &str, more: &[(&str, &str)]) -> Workspace {
    let files = more
        .iter()
        .copied()
        .chain([(path, text)])
        .map(|(n, s)| (n.to_string(), s.into()))
        .collect();
    Workspace::for_scope(
        lang,
        Path::new("."),
        "S",
        files,
        &Budget::new(100_000_000),
        "W".into(),
        7,
    )
    .unwrap()
}
#[test]
fn nested_and_paged() {
    let path = "Brand.java";
    let src = format!(
        "package p; class Brand {{\n void deleteBrand(Long id) {{\n  return;\n }}\n\n void deleteBrand(\n java.util.List<Long> ids) {{}}\n class A {{class Same{{}}}} class B {{class Same{{}}}}\n{}\n}}",
        (0..165)
            .map(|i| format!("void run{i}(){{}}\n"))
            .collect::<String>()
    );
    let w = workspace(Language::Java, path, &src, &[]);
    let page = w
        .outline(path, &src, None, &|| 1, &Cancellation::default())
        .unwrap()
        .unwrap();
    assert!(page.reason.is_none());
    assert!(page.items.iter().any(|row| row["name"] == "run164"));
    let nested: Vec<_> = page.items.iter().filter(|r| r["name"] == "Same").collect();
    assert_eq!(nested.len(), 2);
    assert_ne!(nested[0]["parentId"], nested[1]["parentId"]);
    assert_eq!(page.items[1]["body"]["end"]["line"], 3);
    assert_eq!(page.items[2]["body"]["start"]["line"], 5);
    let tick = std::sync::atomic::AtomicU64::new(1);
    assert!(
        w.outline(
            path,
            &src,
            None,
            &|| tick.fetch_add(1, std::sync::atomic::Ordering::AcqRel),
            &Cancellation::default()
        )
        .is_err()
    );
}
#[test]
fn javascript() {
    let text = "function go(x){} function next(){}";
    let page = workspace(Language::Web, "a.js", text, &[])
        .outline("a.js", text, None, &|| 7, &Cancellation::default())
        .unwrap()
        .unwrap();
    assert_eq!(page.items[0]["name"], "go");
    assert_eq!(page.items[1]["name"], "next");
}
#[test]
fn rust_cross_file() {
    let text = "pub mod api; mod other { pub trait Read {fn read(&self);} }\nstruct S;\nimpl crate::api::Read for S {\n fn read(&self){}\n}\nimpl S { fn read(&self){} }";
    let w = workspace(
        Language::Rust,
        "src/lib.rs",
        text,
        &[
            ("src/api.rs", "pub trait Read {\n fn read(&self);\n}"),
            ("Cargo.toml", "[package]\nname='fixture'\nversion='0.1.0'"),
        ],
    );
    let window = Range {
        start: Position {
            line: 3,
            character: 0,
        },
        end: Position {
            line: 4,
            character: 0,
        },
    };
    let links = w
        .outline(
            "src/lib.rs",
            text,
            Some(window),
            &|| 8,
            &Cancellation::default(),
        )
        .unwrap()
        .unwrap();
    assert_eq!(links.items.len(), 1);
    assert_eq!(links.items[0]["relative"], "src/api.rs");
    assert_eq!(links.items[0]["down"], false);
}
fn cross_file(lang: Language, files: [(&str, &str); 3], names: [&str; 2], target_line: u64) {
    let budget = Budget::new(100_000_000);
    let data = files
        .iter()
        .map(|(p, s)| (p.to_string(), (*s).into()))
        .collect();
    let w = Workspace::for_scope(lang, Path::new("."), "S", data, &budget, "W".into(), 7).unwrap();
    let cancel = Cancellation::default();
    for (from, to, down) in [(0, 1, true), (1, 0, false)] {
        let (p, s) = files[from];
        let end = Position {
            line: (s.lines().count() - 1) as u32,
            character: s.lines().last().unwrap().encode_utf16().count() as u32,
        };
        let visible = Some(Range {
            start: Position {
                line: 0,
                character: 0,
            },
            end,
        });
        let page = w.outline(p, s, visible, &|| 8, &cancel).unwrap().unwrap();
        let links: Vec<_> = page
            .items
            .iter()
            .filter(|v| v["name"] == names[to])
            .collect();
        assert_eq!(links.len(), 1, "{p}: {:?}", page.items);
        let edge = links[0];
        assert_eq!(edge["relative"], files[to].0);
        assert_eq!(edge["down"], down);
        assert_eq!(edge["line"], if down { target_line } else { 1 });
        assert_eq!(edge["exact"], true);
        assert!(page.items.iter().all(|v| v["relative"] != files[2].0));
        let structure = w
            .outline(files[to].0, files[to].1, None, &|| 8, &cancel)
            .unwrap()
            .unwrap();
        assert!(
            structure
                .items
                .iter()
                .any(|d| d["symbolId"] == edge["targetId"] && d["range"] == edge["range"])
        );
    }
}
#[test]
fn java_generic_cross_file() {
    cross_file(
        Language::Java,
        [
            ("Repo.java", "package p; interface Repo<T>{void save(T v);}"),
            (
                "Impl.java",
                "package p; class Impl implements Repo<Long>{\n public void save(String v){}\n public void save(Long id){}\n}",
            ),
            (
                "Other.java",
                "package q; interface Repo<T>{void save(T v);}",
            ),
        ],
        ["save", "save"],
        3,
    );
}
#[test]
fn web_import_cross_file() {
    cross_file(
        Language::Web,
        [
            ("b.ts", "export interface Api {}"),
            (
                "impl.ts",
                "import type {Api as I} from './b';\nexport class Impl implements I {}",
            ),
            ("a.ts", "export interface Api {}"),
        ],
        ["Api", "Impl"],
        2,
    );
}

#[test]
fn rich_outline_is_bounded_and_can_visit_the_fourth_window() {
    let src = format!(
        "class Many {{\n{}\n}}",
        (1..=620)
            .map(|i| format!("void run{i}() {{}}\n"))
            .collect::<String>()
    );
    let w = workspace(Language::Java, "Many.java", &src, &[]);
    for offset in [0usize, 200, 400, 600] {
        let page = w
            .outline_window(
                "Many.java",
                &src,
                None,
                &|| 17,
                &Cancellation::default(),
                outline::OutlineWindow { offset, down: None },
                |_| true,
            )
            .unwrap()
            .unwrap();
        assert_eq!(page.previous, offset.checked_sub(200));
        assert_eq!(page.next, (offset < 600).then_some(offset + 200));
        assert_eq!(page.items.len(), (621 - offset).min(200));
        assert!(page.reason.is_none());
        if offset == 600 {
            assert!(page.items.iter().any(|r| r["name"] == "run620"));
        }
    }
}

#[test]
fn visible_origins_do_not_merge_on_the_same_line_or_stop_after_600_edges() {
    let api = "package p; interface Api { void alpha(); void beta(); }";
    let classes = format!("package p;\n{}", (0..201)
        .map(|i| format!("class Impl{i} implements Api {{ public void alpha(){{}} public void beta(){{}} }}\n"))
        .collect::<String>());
    let w = workspace(Language::Java, "Api.java", api, &[("Impl.java", &classes)]);
    let visible = Range {
        start: Position {
            line: 0,
            character: 0,
        },
        end: Position {
            line: 0,
            character: api.len() as u32,
        },
    };
    let cancel = Cancellation::default();
    let summary = w
        .outline("Api.java", api, Some(visible), &|| 18, &cancel)
        .unwrap()
        .unwrap();
    assert_eq!(summary.items.len(), 3);
    for name in ["alpha", "beta"] {
        let row = summary.items.iter().find(|r| r["name"] == name).unwrap();
        assert_eq!(row["targetCount"], 201);
        let origin: Range = serde_json::from_value(row["origin"].clone()).unwrap();
        let second = w
            .outline_window(
                "Api.java",
                api,
                Some(origin),
                &|| 18,
                &cancel,
                outline::OutlineWindow {
                    offset: 200,
                    down: Some(true),
                },
                |_| true,
            )
            .unwrap()
            .unwrap();
        assert_eq!(second.items.len(), 1);
        assert_eq!(second.items[0]["name"], name);
        assert_eq!(second.previous, Some(0));
        assert!(second.next.is_none());
        assert!(second.reason.is_some());
    }
}
