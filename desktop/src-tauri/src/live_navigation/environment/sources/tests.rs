use super::*;
use std::{cell::Cell, fs, io::Write};
use zip::{ZipWriter, write::SimpleFileOptions};

const LIMITS: Limits = Limits {
    archive_bytes: 1 << 20,
    entry_bytes: 1 << 18,
};
const SOURCE: &str = "package example; public class Api {}";

fn binding() -> Binding {
    Binding {
        project: "project-a".into(),
        module: "module-a".into(),
        session: "analysis-1".into(),
        revision: 3,
        epoch: 5,
        qualified_type: "example.Api".into(),
        origin: Origin::Maven {
            group: "org.example".into(),
            artifact: "demo".into(),
            version: "1.0".into(),
        },
    }
}

fn archive(path: &Path, files: &[(&str, &str)]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut writer = ZipWriter::new(fs::File::create(path).unwrap());
    for &(name, source) in files {
        writer
            .start_file(name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(source.as_bytes()).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn selected_source_resolves_only_a_partial_definition_and_rechecks_on_open() {
    use hyper_lsp_core::{Cancellation, MemoryHost};
    use serde_json::json;
    use std::collections::BTreeMap;

    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("org/example/demo/1.0/demo-1.0-sources.jar");
    let source = "package example; public class Api { public long value(){ return 1; } }";
    archive(&path, &[("example/Api.java", source)]);
    let b = binding();
    let grant = Grant::authorize(&b, &path, LIMITS, || true).unwrap();
    let ticket = grant.ticket();
    let caller = "import example.Api; class C { Api a; void f(){ a.value(); } }";
    let root = "file:///fixture/";
    let provider =
        hyper_java_lsp::create_provider(&b.project, b.revision, root, &json!({"C.java":caller}))
            .unwrap();
    let request = json!({
        "contract":"H1", "operation":"definition", "revision":b.revision,
        "workspaceId":b.project, "sessionId":b.session, "requestId":"synthetic",
        "document":{"uri":"file:///fixture/C.java","version":1},
        "position":{"line":0,"character":caller.find("value").unwrap()}
    });
    let uri = format!("jar:file:///fixture/{ticket}.jar!/example/Api.java");
    let preview = grant.open(&b, ticket, LIMITS, || true).unwrap();
    let result = {
        let host = MemoryHost::new(root, 65536, b.revision, BTreeMap::new())
            .with_dependencies(BTreeMap::from([(uri.clone(), preview.text.into())]));
        provider
            .query_with_dependency(
                &request,
                &host,
                &uri,
                &Cancellation::default(),
                LIMITS.entry_bytes,
            )
            .unwrap()
    };
    assert_eq!(result["status"], "partial");
    assert_eq!(result["items"][0]["uri"], uri);
    assert_eq!(result["items"][0]["confidence"], "inferred");
    assert_eq!(provider.query(&request)["items"], json!([]));
    assert_eq!(
        grant.open(&b, ticket, LIMITS, || true).unwrap().version,
        preview.version
    );
    archive(&path, &[("example/Api.java", SOURCE)]);
    assert!(grant.open(&b, ticket, LIMITS, || true).is_err());
}

#[test]
fn exact_coordinate_and_ticket_are_bound_to_the_active_scope() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("org/example/demo/1.0/demo-1.0-sources.jar");
    archive(
        &path,
        &[
            ("example/Api.java", SOURCE),
            ("example/Other.java", "other"),
        ],
    );
    let b = binding();
    let grant = Grant::authorize(&b, &path, LIMITS, || true).unwrap();
    let ticket = grant.ticket();
    let preview = grant.open(&b, ticket, LIMITS, || true).unwrap();
    assert_eq!(preview.text, SOURCE);
    assert_eq!(
        preview.version,
        <[u8; 32]>::from(Sha256::digest(SOURCE.as_bytes()))
    );
    assert!(grant.open(&b, Uuid::new_v4(), LIMITS, || true).is_err());
    for changed in [
        Binding {
            session: "analysis-2".into(),
            ..b.clone()
        },
        Binding {
            project: "project-b".into(),
            ..b.clone()
        },
        Binding {
            revision: 4,
            ..b.clone()
        },
        Binding {
            epoch: 6,
            ..b.clone()
        },
        Binding {
            module: "module-b".into(),
            ..b.clone()
        },
        Binding {
            qualified_type: "example.Other".into(),
            ..b.clone()
        },
    ] {
        assert_eq!(
            grant.open(&changed, ticket, LIMITS, || true).err(),
            Some(Failure::Denied)
        );
    }
    let mut wrong = b.clone();
    wrong.qualified_type = "../example.Api".into();
    assert!(Grant::authorize(&wrong, &path, LIMITS, || true).is_err());
    assert!(
        Grant::authorize(
            &b,
            &temp.path().join("demo-1.0-sources.jar"),
            LIMITS,
            || true
        )
        .is_err()
    );
    archive(
        &path,
        &[("example/Api.java", "package example; public class New {}")],
    );
    assert_eq!(
        grant.open(&b, ticket, LIMITS, || true).err(),
        Some(Failure::Stale)
    );
}

#[test]
fn jdk_checks_cancellation_budget_and_revocation_even_mid_read() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("src.zip");
    let b = Binding {
        origin: Origin::Jdk {
            module: "java.base".into(),
        },
        ..binding()
    };
    archive(&path, &[("java.base/example/Api.java", SOURCE)]);
    let grant = Grant::authorize(&b, &path, LIMITS, || true).unwrap();
    let open = |limits, check: &dyn Fn() -> bool| grant.open(&b, grant.ticket(), limits, check);
    assert_eq!(
        open(
            Limits {
                entry_bytes: 2,
                ..LIMITS
            },
            &|| true
        )
        .err(),
        Some(Failure::Budget)
    );
    assert_eq!(
        open(
            Limits {
                archive_bytes: 2,
                ..LIMITS
            },
            &|| true
        )
        .err(),
        Some(Failure::Budget)
    );
    let calls = Cell::new(0);
    assert_eq!(
        open(LIMITS, &|| {
            calls.set(calls.get() + 1);
            calls.get() < 4
        })
        .err(),
        Some(Failure::Stale)
    );
    assert_eq!(open(LIMITS, &|| true).unwrap().text, SOURCE);
    let calls = Cell::new(0);
    assert_eq!(
        open(LIMITS, &|| {
            calls.set(calls.get() + 1);
            if calls.get() == 4 {
                grant.revoke();
            }
            true
        })
        .err(),
        Some(Failure::Stale)
    );
    assert_eq!(open(LIMITS, &|| true).err(), Some(Failure::Stale));
}

#[test]
fn refuses_ambiguous_missing_and_linked_archives() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("org/example/demo/1.0/demo-1.0-sources.jar");
    let check = || Grant::authorize(&binding(), &path, LIMITS, || true);
    archive(
        &path,
        &[("example/Api.java", SOURCE), ("example/api.java", "other")],
    );
    assert!(check().is_err());
    // ZipWriter refuses duplicate names. Change the case in both the local and
    // central headers so the fixture contains two identical entry names.
    let mut bytes = fs::read(&path).unwrap();
    let alias = b"example/api.java";
    let positions: Vec<_> = bytes
        .windows(alias.len())
        .enumerate()
        .filter_map(|(i, name)| (name == alias).then_some(i))
        .collect();
    assert_eq!(positions.len(), 2);
    for i in positions {
        bytes[i + "example/".len()] = b'A';
    }
    fs::write(&path, bytes).unwrap();
    assert!(check().is_err());
    archive(&path, &[("example/Other.java", "other")]);
    assert_eq!(check().err(), Some(Failure::Missing));
    archive(&path, &[("example/Api.java", SOURCE)]);
    let sibling = temp.path().join("sibling.jar");
    fs::hard_link(&path, &sibling).unwrap();
    assert_eq!(check().err(), Some(Failure::Denied));
    #[cfg(unix)]
    {
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(sibling, &path).unwrap();
        assert_eq!(check().err(), Some(Failure::Denied));
    }
}
