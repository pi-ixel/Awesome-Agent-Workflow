use super::*;
use crate::language_services::{Files, Language, domain::Domain};
use hyper_lsp_core::Budget;
use std::sync::Arc;

fn fixture(
    lang: Language,
    name: &str,
    source: &str,
) -> (tempfile::TempDir, Domain, Workspace, Value) {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap();
    let mut domain =
        Domain::open(&root, "format", Arc::new(Budget::new(100_000_000)), None).unwrap();
    let session = domain.session("editor").unwrap();
    let mut files = Files::from([(name.to_owned(), Arc::from(source))]);
    let manifest = (lang == Language::Rust).then_some("[package]\nname='example'");
    if let Some(text) = manifest {
        files.insert("Cargo.toml".into(), text.into());
    }
    domain.save(lang, &files).unwrap();
    let workspace = domain.bind(lang, "editor", session, manifest).unwrap();
    let payload = json!({
        "requestId":"format-request", "docId":"buffer", "bufferVersion":7,
        "path":root.join(name).to_string_lossy(), "text":source.replace("\r\n", "\n"),
        "action":{"op":"format","style":"default","newline":"\r\n"}
    });
    (folder, domain, workspace, payload)
}

fn run(workspace: &mut Workspace, name: &str, req: &Value) -> Outcome<Value> {
    workspace.assist(name, req, &|| 12, &Cancellation::default(), |p| {
        p.to_string_lossy().into_owned()
    })
}

#[test]
fn rust_format_only_edits_selected_assignment_and_rejects_stale_text() {
    let name = "src/lib.rs";
    let source = "fn f(){let before=1;\r\nlet item=\"x=y\"; m!(a=b);\r\nlet after=2;}";
    let (_folder, domain, mut workspace, mut req) = fixture(Language::Rust, name, source);
    let caps = workspace.capabilities().unwrap();
    assert_eq!(caps["protocol"], "editor.v1");
    assert!(
        caps["operations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|op| op == "format")
    );
    req["action"]["selection"] =
        json!({"start":{"line":1,"character":0},"end":{"line":1,"character":23}});
    let page = run(&mut workspace, name, &req).unwrap();
    for key in ["requestId", "docId", "bufferVersion"] {
        assert_eq!(page[key], req[key]);
    }
    assert_eq!(page["complete"], true);
    assert!(page["nextCursor"].is_null() && page["reason"].is_null());
    assert_eq!(
        page["items"],
        json!([{
            "op":"format","id":"rust.assignment-spacing",
            "edits":[{"range":{"start":{"line":1,"character":8},"end":{"line":1,"character":9}},
                "expected":"=","insert":" = "}]
        }])
    );
    domain
        .edit(Language::Rust, "editor", name, 2, "fn updated() {}".into())
        .unwrap();
    assert_eq!(run(&mut workspace, name, &req), Err(Status::Stale));
}

#[test]
fn limited_whole_file_results_preserve_provider_coverage() {
    for (lang, name, text, reason) in [
        (
            Language::Java,
            "Caller.java",
            "class Caller {\r\nvoid f() {}\r\n}\r\n",
            "Java block indentation only",
        ),
        (
            Language::Web,
            "index.ts",
            "const value=1;\r\n",
            "Local script declarations only",
        ),
    ] {
        let (_folder, _domain, mut workspace, req) = fixture(lang, name, text);
        let page = run(&mut workspace, name, &req).unwrap();
        assert_eq!(page["complete"], false);
        assert_eq!(page["reason"], reason);
        assert!(page["nextCursor"].is_null());
        if lang == Language::Java {
            assert_eq!(page["items"][0]["edits"][0]["insert"], "    ");
        }
    }
}

#[test]
fn format_does_not_fallback_on_invalid_range_style_or_request_identity() {
    let name = "Caller.java";
    let (_folder, _domain, mut workspace, req) =
        fixture(Language::Java, name, "//🧭\nclass Caller {}");
    for (start, end) in [(2, 2), (4, 2), (3, 4), (0, 5)] {
        let mut invalid = req.clone();
        invalid["action"]["selection"] =
            json!({"start":{"line":0,"character":start},"end":{"line":0,"character":end}});
        assert!(run(&mut workspace, name, &invalid).is_err());
    }
    for (key, value) in [
        ("style", "external"),
        ("newline", "\r"),
        ("op", "unknown"),
        ("command", "tool"),
    ] {
        let mut invalid = req.clone();
        invalid["action"][key] = json!(value);
        assert!(run(&mut workspace, name, &invalid).is_err());
    }
    for (key, value) in [
        ("bufferVersion", json!(0)),
        ("cursor", json!("unexpected")),
        ("path", json!("other.java")),
    ] {
        let mut invalid = req.clone();
        invalid[key] = value;
        assert!(run(&mut workspace, name, &invalid).is_err());
    }
    let generation = std::sync::atomic::AtomicU64::new(10);
    assert_eq!(
        workspace.assist(
            name,
            &req,
            &|| generation.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            &Cancellation::default(),
            |p| p.to_string_lossy().into_owned()
        ),
        Err(Status::Stale)
    );
}

#[test]
fn format_maps_bom_and_drops_line_ending_only_changes() {
    let coords = Coordinates::new("\u{feff}x\r\ny", "x\ny").unwrap();
    let range = Range {
        start: Position {
            line: 0,
            character: 2,
        },
        end: Position {
            line: 1,
            character: 0,
        },
    };
    let edit = |insert: &str| Edit {
        range,
        expected: "\r\n".into(),
        insert: insert.into(),
    };
    assert!(coords.format_edits(vec![edit("\n")]).unwrap().is_empty());
    assert_eq!(
        coords.format_edits(vec![edit("\r\n  ")]).unwrap(),
        vec![json!({
            "range":{"start":{"line":0,"character":1},"end":{"line":1,"character":0}},
            "expected":"\n","insert":"\n  "
        })]
    );
}
