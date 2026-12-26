// Desktop H1 entry points, sharing one authorization,
// one Core runtime and one session. All languages deliberately use the same names.
use super::*;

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
    let dir = tempfile::tempdir().unwrap();
    let mut domain = Domain::open(
        dir.path(),
        "matrix",
        Arc::new(Budget::new(100_000_000)),
        None,
    )
    .unwrap();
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
        let pending = w.begin(case.caller, call, case.source).unwrap();
        assert_eq!(rows(w, pending)[0].1.range.start.line, 1);
    }
}
