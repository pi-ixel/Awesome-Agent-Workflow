// Desktop's actual H1 and editor.v1 entry points, sharing one authorization,
// one Core runtime and one session. All languages deliberately use the same names.
use super::*;
use serde_json::{Value, json};

const CARGO: &str = "[package]\nname='example'\nversion='0.1.0'";
const SESSION: &str = "workspace-editor";

#[derive(Clone, Copy)]
struct Case {
    language: Language,
    caller: &'static str,
    source: &'static str,
    target: &'static str,
    declaration: &'static str,
    contract: &'static str,
    implementation: &'static str,
}
const CASES: [Case; 3] = [
    Case {
        language: Language::Java,
        caller: "Caller.java",
        source: "class Caller { Api api; void call(Long id){ api.run(id); } }",
        target: "Api.java",
        declaration: "interface Api { void run(Long id); }",
        contract: "Contract.java",
        implementation: "interface Contract {} class Service implements Contract {}",
    },
    Case {
        language: Language::Web,
        caller: "caller.ts",
        source: "import {run} from './api';\r\n/*🧭*/ run('x');",
        target: "api.ts",
        declaration: "export function run(name: string): void {}",
        contract: "contract.ts",
        implementation: "interface Contract {} class Service implements Contract {}",
    },
    Case {
        language: Language::Rust,
        caller: "src/lib.rs",
        source: "mod api;\nmod contract;\nfn call(){api::run(1,2);}",
        target: "src/api.rs",
        declaration: "pub fn run(a:i32,b:i32)->i32 {a+b}",
        contract: "src/contract.rs",
        implementation: "pub trait Contract {} pub struct Service; impl Contract for Service {}",
    },
];

fn fixture() -> (tempfile::TempDir, Domain, Vec<Workspace>) {
    shared_fixture(Arc::new(Budget::new(100_000_000)))
}

fn shared_fixture(budget: Arc<Budget>) -> (tempfile::TempDir, Domain, Vec<Workspace>) {
    let dir = tempfile::tempdir().unwrap();
    let mut domain = Domain::open(dir.path(), "matrix", budget, None).unwrap();
    let session = domain.session(SESSION).unwrap();
    for case in &CASES {
        let mut files = Files::from([
            (case.caller.to_owned(), case.source.into()),
            (case.target.to_owned(), case.declaration.into()),
            (case.contract.to_owned(), case.implementation.into()),
        ]);
        if case.language == Language::Rust {
            files.insert("Cargo.toml".into(), CARGO.into());
        }
        domain.save(case.language, &files).unwrap();
    }
    let workspaces = CASES
        .iter()
        .map(|case| {
            domain
                .bind(
                    case.language,
                    SESSION,
                    session.clone(),
                    (case.language == Language::Rust).then_some(CARGO),
                )
                .unwrap()
        })
        .collect();
    (dir, domain, workspaces)
}

fn at(source: &str, token: &str) -> Position {
    hyper_lsp_core::position(source, source.find(token).unwrap()).unwrap()
}

fn rows(w: &mut Workspace, pending: Pending) -> Vec<(String, Item)> {
    let answer = pending.resolve();
    assert!(
        matches!(answer.status(), Status::Ok | Status::Partial),
        "{:?}: {:?}",
        w.language,
        answer.page
    );
    w.candidates(answer).unwrap().0
}

#[test]
fn hosted_hover_is_a_read_only_query_and_cannot_commit_a_jump() {
    let (_dir, _domain, mut workspaces) = fixture();
    for (case, w) in CASES.iter().zip(&mut workspaces) {
        let call = at(case.source, "run(");
        let hover = |w: &mut Workspace| {
            w.navigate(case.caller, call, case.source, Operation::Hover)
                .unwrap()
        };
        let pending = hover(w);
        if !w.provider.describe().operations.contains(&Operation::Hover) {
            assert_eq!(pending.resolve().status(), Status::Unsupported);
            continue;
        }
        let (answer, previous, next) = pending.resolve_page(0).unwrap();
        assert_eq!((previous, next), (None, None));
        let (items, _) = w.candidates(answer).unwrap();
        assert_eq!(items.len(), 1, "{:?}: {items:?}", case.language);
        let (path, item) = &items[0];
        assert_eq!(path, case.caller);
        assert_eq!(item.name, "run");
        let answer = hover(w).resolve();
        assert!(matches!(w.commit(answer), Err(Error::Invalid)));
        let stale = hover(w).resolve();
        w.cancel();
        assert!(matches!(w.candidates(stale), Err(Error::Stale)));
    }
}

#[test]
fn h1_routes_same_names_to_their_own_language_and_document() {
    let (_dir, _domain, mut workspaces) = fixture();
    for (case, w) in CASES.iter().zip(&mut workspaces) {
        let call = at(case.source, "run(");
        let definition = w.begin(case.caller, call, case.source).unwrap();
        let hits = rows(w, definition);
        assert_eq!(hits.len(), 1, "{:?}: {hits:?}", case.language);
        assert_eq!(hits[0].0, case.target);
        assert_eq!(hits[0].1.range.start, at(case.declaration, "run("));
        let refs = w
            .navigate(case.caller, call, case.source, Operation::References)
            .unwrap();
        let hits = rows(w, refs);
        assert!(
            hits.iter()
                .any(|(path, item)| path == case.caller && item.range.start == call),
            "{:?}: {hits:?}",
            case.language
        );
        let implementation = w
            .navigate(
                case.contract,
                at(case.implementation, "Contract"),
                case.implementation,
                Operation::Implementation,
            )
            .unwrap();
        let hits = rows(w, implementation);
        assert!(
            hits.iter()
                .any(|(path, item)| path == case.contract && item.name == "Service"),
            "{:?}: {hits:?}",
            case.language
        );
        let outline = w
            .navigate(
                case.target,
                at(case.declaration, "run("),
                case.declaration,
                Operation::DocumentSymbol,
            )
            .unwrap();
        let hits = rows(w, outline);
        assert!(
            !hits.is_empty() && hits.iter().all(|(path, _)| path == case.target),
            "{:?}: {hits:?}",
            case.language
        );
        let symbols = w.symbols("run").unwrap();
        let hits = rows(w, symbols);
        assert!(
            hits.iter()
                .any(|(path, item)| path == case.target && item.name == "run"),
            "{:?}: {hits:?}",
            case.language
        );
    }
}

fn assist(w: &mut Workspace, case: &Case, action: Value) -> Value {
    let payload = json!({
        "requestId":"request","docId":case.caller,"bufferVersion":3,
        "path":w.root.join(case.caller).to_string_lossy(),
        "text":case.source.replace("\r\n","\n"),"action":action,
    });
    let page = w
        .assist(
            case.caller,
            &payload,
            &|| 9,
            &Cancellation::default(),
            |p| p.to_string_lossy().into_owned(),
        )
        .unwrap();
    for key in ["docId", "bufferVersion", "requestId"] {
        assert_eq!(page[key], payload[key]);
    }
    assert!(
        page["complete"] == true || page["reason"].is_string() || page["nextCursor"].is_string()
    );
    page
}

#[test]
fn java_project_diagnostics_use_the_session_without_a_document_filter() {
    let (_dir, domain, mut workers) = fixture();
    let (case, w) = CASES
        .iter()
        .zip(&mut workers)
        .find(|(case, _)| case.language == Language::Java)
        .unwrap();
    // Keep the editor anchored on the interface. Only a project check can
    // report a mismatched call in the separate caller after a signature edit.
    let mut view = *case;
    view.caller = case.target;
    view.source = case.declaration;
    let diagnostics = |w: &mut Workspace, view: &Case, scope: &str| {
        assist(w, view, json!({"op":"diagnostics", "scope":scope}))
    };
    assert_eq!(diagnostics(w, &view, "project")["items"], json!([]));
    view.source = "interface Api { void run(String id); }";
    domain
        .edit(case.language, SESSION, case.target, 2, view.source.into())
        .unwrap();
    assert_eq!(diagnostics(w, &view, "file")["items"], json!([]));
    let page = diagnostics(w, &view, "project");
    assert_eq!(page["complete"], false, "{page}");
    assert_eq!(page["items"].as_array().unwrap().len(), 1, "{page}");
    let mismatch = &page["items"][0];
    assert_eq!(mismatch["rule"], "java.argument.type");
    assert_eq!(
        mismatch["location"]["path"],
        w.root.join(case.caller).to_string_lossy().into_owned()
    );
    domain
        .edit(
            case.language,
            SESSION,
            case.target,
            3,
            case.declaration.into(),
        )
        .unwrap();
    view.source = case.declaration;
    assert_eq!(diagnostics(w, &view, "project")["items"], json!([]));
}

#[test]
fn editor_v1_uses_the_h1_session_for_call_info_and_diagnostics() {
    let (_dir, _domain, mut workspaces) = fixture();
    for (case, w) in CASES.iter().zip(&mut workspaces) {
        let caps = w.capabilities().unwrap();
        assert_eq!(caps["protocol"], "editor.v1");
        for op in [
            "completion",
            "hover",
            "signatureHelp",
            "diagnostics",
            "codeActions",
            "format",
        ] {
            assert!(
                caps["operations"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v == op),
                "{caps}"
            );
        }
        let call = at(case.source, "run(");
        let hover = assist(w, case, json!({"op":"hover","position":call}));
        let entry = &hover["items"][0];
        assert_eq!(entry["op"], "hover", "{:?}: {hover}", case.language);
        assert_eq!(
            entry["source"]["path"],
            w.root.join(case.target).to_string_lossy().into_owned()
        );
        assert_eq!(
            entry["source"]["range"]["start"],
            json!(at(case.declaration, "run("))
        );
        let argument = Position {
            character: call.character + 4,
            ..call
        };
        let help = assist(w, case, json!({"op":"signatureHelp","position":argument}));
        let signature = &help["items"][0];
        assert_eq!(
            signature["activeParameter"], 0,
            "{:?}: {help}",
            case.language
        );
        assert_eq!(signature["signatures"][0], entry["signature"]);
        let diagnostics = assist(w, case, json!({"op":"diagnostics","scope":"file"}));
        assert_eq!(
            diagnostics["items"],
            json!([]),
            "{:?}: {diagnostics}",
            case.language
        );
    }
}

#[test]
#[cfg(windows)]
fn all_three_provider_caches_reopen_and_refresh_independently() {
    verify_cache_reopens(false);
}

#[test]
#[cfg(windows)]
fn nonresident_manifest_reuses_all_three_analysis_caches() {
    verify_cache_reopens(true);
}

#[cfg(windows)]
fn verify_cache_reopens(nonresident: bool) {
    let root = tempfile::tempdir().unwrap();
    let private = tempfile::tempdir().unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    // A cache hit for one provider says nothing about the other two. Keep
    // the authorized root, session identity and provider configuration fixed.
    let mut changed = [false; 3];
    for phase in [None, None, Some(0), Some(1), Some(2), None]
        .into_iter()
        .enumerate()
    {
        let (index, change) = phase;
        let mut expected = if index == 0 { [1; 3] } else { [0; 3] };
        if let Some(slot) = change {
            changed[slot] = true;
            expected[slot] = 1;
        }
        let mut domain = Domain::open(
            root.path(),
            "shared-cache-test",
            budget.clone(),
            Some(private.path()),
        )
        .unwrap();
        let session = domain.session(SESSION).unwrap();
        for (slot, (lang, path, initial, updated)) in [
            (
                Language::Java,
                "Item.java",
                "class Item {}",
                "class Other {}",
            ),
            (
                Language::Web,
                "app.ts",
                "export class Item {}",
                "export class Other {}",
            ),
            (
                Language::Rust,
                "src/lib.rs",
                "pub struct Item;",
                "pub struct Other;",
            ),
        ]
        .into_iter()
        .enumerate()
        {
            let text = if changed[slot] { updated } else { initial };
            let mut files: Files = [(path.to_owned(), text.into())].into();
            if lang == Language::Rust {
                files.insert("Cargo.toml".into(), CARGO.into());
            }
            let workspace = if nonresident {
                // Do not populate resident slots. Every read must use the authorized manifest.
                let sources = files
                    .into_iter()
                    .map(|(path, text)| (uri(lang, &domain.root, &path).unwrap(), text))
                    .collect();
                let manifest = Arc::new(page_reads::tests::Sources::new(sources));
                domain
                    .bind_snapshot(lang, SESSION, session.clone(), Some(CARGO), Some(manifest))
                    .unwrap()
            } else {
                domain.save(lang, &files).unwrap();
                domain
                    .bind(lang, SESSION, session.clone(), Some(CARGO))
                    .unwrap()
            };
            let outline = workspace
                .outline(path, text, None, &|| 1, &Cancellation::default())
                .unwrap()
                .unwrap();
            let (present, absent) = if changed[slot] {
                ("Other", "Item")
            } else {
                ("Item", "Other")
            };
            let contains = |name: &str| outline.items.iter().any(|item| item["name"] == name);
            assert!(
                contains(present) && !contains(absent),
                "{lang:?} phase={index} expected={present} got={:?}",
                outline.items
            );
        }
        let stats = domain.stats().unwrap();
        assert_eq!(domain.parses(), expected, "phase={index} stats={stats:?}");
        if expected == [0; 3] {
            assert!(stats.0 >= 3, "phase={index} stats={stats:?}");
        }
        drop(session);
        drop(domain);
        assert_eq!(budget.in_use(), 0);
    }
}

#[test]
fn three_live_requests_isolate_cancellation_and_share_revocation() {
    let budget = Arc::new(Budget::new(100_000_000));
    let (_dir, domain, mut workspaces) = shared_fixture(budget.clone());
    let begin_all = |workers: &mut [Workspace]| {
        workers
            .iter_mut()
            .zip(CASES)
            .map(|(worker, case)| {
                worker
                    .begin(case.caller, at(case.source, "run("), case.source)
                    .unwrap()
            })
            .collect::<Vec<_>>()
    };
    let pending = begin_all(&mut workspaces);
    workspaces[1].cancel();
    for (i, (w, p)) in workspaces.iter_mut().zip(pending).enumerate() {
        assert_eq!(p.cancellation().cancelled(), i == 1);
        if i == 1 {
            assert!(w.candidates(p.resolve()).is_err());
        } else {
            assert_eq!(rows(w, p)[0].0, CASES[i].target);
        }
    }
    let pending = begin_all(&mut workspaces);
    domain.revoke().unwrap();
    for (w, p) in workspaces.iter_mut().zip(pending) {
        assert!(w.candidates(p.resolve()).is_err());
    }
    drop(workspaces);
    drop(domain);
    assert!(budget.peak() > 0);
    assert_eq!(budget.in_use(), 0);
}

#[test]
fn rust_sessions_isolate_drafts_and_cancel_but_reject_both_answers_after_revoke() {
    let budget = Arc::new(Budget::new(100_000_000));
    let (_dir, mut domain, mut workers) = shared_fixture(budget.clone());
    let case = CASES[2];
    assert_eq!(case.language, Language::Rust);
    let mut editor = workers.pop().unwrap();
    drop(workers);
    let other = domain.session("second-editor").unwrap();
    let mut peer = domain
        .bind(Language::Rust, "second-editor", other, Some(CARGO))
        .unwrap();
    let begin = |w: &mut Workspace| {
        w.begin(case.caller, at(case.source, "run("), case.source)
            .unwrap()
    };
    domain
        .edit(
            Language::Rust,
            SESSION,
            case.target,
            2,
            format!("\n{}", case.declaration).into(),
        )
        .unwrap();

    let check = |w: &mut Workspace, pending, line| {
        let hits = rows(w, pending);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].0, case.target);
        assert_eq!(hits[0].1.range.start.line, line);
    };
    let first = begin(&mut editor);
    let second = begin(&mut peer);
    check(&mut editor, first, 1);
    check(&mut peer, second, 0);

    let first = begin(&mut editor);
    let second = begin(&mut peer);
    editor.cancel();
    assert!(first.cancellation().cancelled());
    assert!(!second.cancellation().cancelled());
    assert!(editor.candidates(first.resolve()).is_err());
    check(&mut peer, second, 0);

    let first = begin(&mut editor).resolve();
    let second = begin(&mut peer).resolve();
    for answer in [&first, &second] {
        assert!(matches!(answer.status(), Status::Ok | Status::Partial));
    }
    domain.revoke().unwrap();
    assert!(editor.candidates(first).is_err());
    assert!(peer.candidates(second).is_err());
    drop((editor, peer, domain));
    assert_eq!(budget.in_use(), 0);
}

#[test]
fn cancelled_or_superseded_h1_answers_cannot_be_published() {
    let (_dir, domain, mut workspaces) = fixture();
    for (case, w) in CASES.iter().zip(&mut workspaces) {
        let call = at(case.source, "run(");
        let pending = w.begin(case.caller, call, case.source).unwrap();
        w.cancel();
        assert!(pending.cancellation().cancelled());
        assert!(matches!(w.candidates(pending.resolve()), Err(Error::Stale)));
        let late = w.begin(case.caller, call, case.source).unwrap().resolve();
        domain
            .edit(
                case.language,
                SESSION,
                case.target,
                2,
                format!("\n{}", case.declaration).into(),
            )
            .unwrap();
        assert!(matches!(w.candidates(late), Err(Error::Stale)));
        let hover = assist(w, case, json!({"op":"hover","position":call}));
        assert_eq!(
            hover["items"][0]["source"]["range"]["start"]["line"], 1,
            "{:?}: {hover}",
            case.language
        );
        let pending = w.begin(case.caller, call, case.source).unwrap();
        assert_eq!(rows(w, pending)[0].1.range.start.line, 1);
    }
}

#[test]
fn member_or_local_completion_and_fix_ranges_follow_the_overlay() {
    let (_dir, domain, mut workspaces) = fixture();
    for (case, w) in CASES.iter().zip(&mut workspaces) {
        // Web's script completion covers local declarations, not arbitrary imports.
        let mut view = *case;
        if view.language == Language::Web {
            view.source = "function run(name: string): void {}\r\n/*🧭*/ run('x');";
            domain
                .edit(view.language, SESSION, view.caller, 2, view.source.into())
                .unwrap();
        }
        let start =
            hyper_lsp_core::position(view.source, view.source.rfind("run(").unwrap()).unwrap();
        let pos = Position {
            character: start.character + 2,
            ..start
        };
        let completion = assist(w, &view, json!({"op":"completion","position":pos}));
        let replace = &completion["items"][0]["replace"];
        assert_eq!(
            replace["expected"], "run",
            "{:?}: {completion}",
            view.language
        );
        assert_eq!(replace["insert"], "run");
        assert_eq!(replace["range"]["start"], json!(start));
        let (path, text, expected, insert) = match view.language {
            Language::Java => (
                view.target,
                "interface Api { void run(String id); }",
                "id",
                "java.lang.String.valueOf(id)",
            ),
            Language::Web => (view.caller, "const x = ';;';;\r\n", ";", ""),
            Language::Rust => (
                view.caller,
                "fn f(){\r\n    let x = 3\r\n    let y = x;\r\n}",
                "",
                ";",
            ),
        };
        domain
            .edit(view.language, SESSION, path, 3, text.into())
            .unwrap();
        if path == view.caller {
            view.source = text;
        }
        let page = assist(w, &view, json!({"op":"diagnostics","scope":"file"}));
        let problem = &page["items"][0];
        assert!(problem["id"].is_string(), "{:?}: {page}", view.language);
        let fixes = assist(
            w,
            &view,
            json!({"op":"codeActions","diagnosticId":problem["id"],"range":problem["location"]["range"]}),
        );
        let fix = &fixes["items"][0];
        assert_eq!(
            fix["id"], problem["fixIds"][0],
            "{:?}: {fixes}",
            view.language
        );
        let edit = &fix["edits"][0];
        assert_eq!(edit["expected"], expected);
        assert_eq!(edit["insert"], insert);
        let range: Range = serde_json::from_value(edit["range"].clone()).unwrap();
        let normalized = view.source.replace("\r\n", "\n");
        let offset = |pos| hyper_lsp_core::byte_offset(&normalized, pos).unwrap();
        assert_eq!(
            &normalized[offset(range.start)..offset(range.end)],
            expected
        );
    }
}
