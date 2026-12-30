use super::{Files, Language, domain::Domain};
use hyper_lsp_core::{Budget, Error, Operation, Status, position};
use std::sync::Arc;

#[test]
fn h1_type_definition_resolves_explicit_types_and_rejects_old_answers() {
    for (lang, name, text, needle, expected) in [
        (
            Language::Java,
            "Caller.java",
            "class Caller { Api api; void go(){ api.run(); } }",
            "api;",
            "Api",
        ),
        (
            Language::Web,
            "api.ts",
            "interface Api {} class Client implements Api {} const server: Api = new Client()",
            "server",
            "Api",
        ),
        (
            Language::Rust,
            "src/lib.rs",
            "struct User;\nfn show(user:&User){ consume(user); }",
            "user);",
            "User",
        ),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut domain = Domain::open(
            tmp.path(),
            "types",
            Arc::new(Budget::new(100_000_000)),
            None,
        )
        .unwrap();
        let session = domain.session("editor").unwrap();
        let mut files = Files::from([(name.to_owned(), text.into())]);
        let manifest =
            (lang == Language::Rust).then_some("[package]\nname='example'\nversion='0.1.0'");
        if let Some(cargo) = manifest {
            files.insert("Cargo.toml".into(), cargo.into());
        }
        if lang == Language::Java {
            files.insert("Api.java".into(), "interface Api { void run(); }".into());
        }
        domain.save(lang, &files).unwrap();
        let mut w = domain.bind(lang, "editor", session, manifest).unwrap();
        let point = position(text, text.find(needle).unwrap() + 1).unwrap();
        let (answer, previous, next) = w
            .navigate(name, point, text, Operation::TypeDefinition)
            .unwrap()
            .resolve_page(0)
            .unwrap();
        assert!(previous.is_none() && next.is_none());
        assert!(matches!(answer.status(), Status::Ok | Status::Partial));
        let (items, complete) = w.candidates(answer).unwrap();
        assert_eq!(items.len(), 1, "{lang:?}: {items:?}");
        let (path, item) = &items[0];
        assert_eq!(item.name, expected, "{lang:?}");
        assert_eq!(
            path,
            if lang == Language::Java {
                "Api.java"
            } else {
                name
            }
        );
        let answer = w
            .navigate(name, point, text, Operation::TypeDefinition)
            .unwrap()
            .resolve();
        let direct = w.commit(answer).unwrap();
        assert_eq!(
            direct.is_some(),
            complete && item.confidence == hyper_lsp_core::Confidence::Exact
        );
        let old = w
            .navigate(name, point, text, Operation::TypeDefinition)
            .unwrap()
            .resolve();
        domain
            .edit(lang, "editor", name, 2, format!("\n{text}").into())
            .unwrap();
        assert!(matches!(w.candidates(old), Err(Error::Stale)));
        assert!(matches!(
            w.navigate(name, point, text, Operation::TypeDefinition),
            Err(Error::Stale)
        ));
    }
}
