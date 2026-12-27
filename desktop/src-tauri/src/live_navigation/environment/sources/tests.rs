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
fn selected_source_keeps_navigation_and_hover_partial_and_rechecks_on_open() {
    use hyper_lsp_core::{Cancellation, Error, MemoryHost};
    use serde_json::json;
    use std::collections::BTreeMap;

    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("org/example/demo/1.0/demo-1.0-sources.jar");
    let source = "package example; public interface Api { void run(); }";
    archive(&path, &[("example/Api.java", source)]);
    let b = binding();
    let grant = Grant::authorize(&b, &path, LIMITS, || true).unwrap();
    let ticket = grant.ticket();
    let caller = "import example.Api; class C { Api service; void f(){ service.run(); } }";
    let root = "file:///fixture/";
    let provider =
        hyper_java_lsp::create_provider(&b.project, b.revision, root, &json!({"C.java":caller}))
            .unwrap();
    let uri = format!("jar:file:///fixture/{ticket}.jar!/example/Api.java");
    let version = grant.open(&b, ticket, LIMITS, || true).unwrap().version;
    for (operation, needle) in [
        ("definition", "run()"),
        ("typeDefinition", "service;"),
        ("hover", "run()"),
    ] {
        let at = caller.find(needle).unwrap();
        let request = json!({
            "contract":"H1", "operation":operation, "revision":b.revision,
            "workspaceId":b.project, "sessionId":b.session, "requestId":operation,
            "document":{"uri":"file:///fixture/C.java","version":1},
            "position":{"line":0,"character":at}
        });
        let preview = grant.open(&b, ticket, LIMITS, || true).unwrap();
        assert_eq!(preview.version, version);
        let empty = || MemoryHost::new(root, 65536, b.revision, BTreeMap::new());
        let host = empty().with_dependencies(BTreeMap::from([(uri.clone(), preview.text.into())]));
        let cancel = Cancellation::default();
        let query = |host: &MemoryHost| {
            provider.query_with_dependency(&request, host, &uri, &cancel, LIMITS.entry_bytes)
        };
        let result = query(&host).unwrap();
        assert_eq!(result["status"], "partial");
        assert_eq!(result["complete"], false);
        assert_eq!(result["items"].as_array().unwrap().len(), 1);
        let hit = &result["items"][0];
        assert_eq!(hit["confidence"], "inferred");
        if operation == "hover" {
            assert_eq!(hit["text"], "example.Api.run()");
            assert_eq!(hit["range"]["start"]["character"], at);
        } else {
            assert_eq!(hit["uri"], uri);
            let target = if operation == "definition" {
                "run()"
            } else {
                "Api"
            };
            assert_eq!(
                hit["range"]["start"]["character"],
                source.find(target).unwrap()
            );
        }
        assert!(grant.open(&b, ticket, LIMITS, || false).is_err());
        assert!(matches!(query(&empty()), Err(Error::Denied)));
        assert_eq!(provider.query(&request)["items"], json!([]));
        cancel.cancel();
        assert!(matches!(query(&host), Err(Error::Cancelled)));
    }
    archive(&path, &[("example/Api.java", SOURCE)]);
    assert!(grant.open(&b, ticket, LIMITS, || true).is_err());
}

#[test]
fn dependency_cursor_reopens_only_the_selected_version_with_live_permission() {
    use hyper_lsp_core::{Cancellation, MemoryHost};
    use serde_json::json;
    use std::collections::BTreeMap;

    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("org/example/demo/1.0/demo-1.0-sources.jar");
    let source = "package example; public interface Api { void run(String s); void run(Long n); }";
    let other = "package example; public class Other {}";
    archive(
        &path,
        &[("example/Api.java", source), ("example/Other.java", other)],
    );
    let b = binding();
    let grant = Grant::authorize(&b, &path, LIMITS, || true).unwrap();
    let ticket = grant.ticket();
    let uri = format!("jar:file:///fixture/{ticket}.jar!/example/Api.java");
    let caller = "import example.Api; class C { Api a; void go(){ a.run(unknown); } }";
    let root = "file:///fixture/";
    let provider =
        hyper_java_lsp::create_provider(&b.project, b.revision, root, &json!({"C.java":caller}))
            .unwrap();
    let mut request = json!({
        "contract":"H1","operation":"definition","workspaceId":b.project,
        "revision":b.revision,"sessionId":b.session,"requestId":"overloads","limit":1,
        "document":{"uri":"file:///fixture/C.java","version":1},
        "position":{"line":0,"character":caller.find("run(").unwrap()}
    });
    let allowed = Cell::new(true);
    let page = |request: &serde_json::Value| {
        let preview = grant.open(&b, ticket, LIMITS, || allowed.get()).ok()?;
        let host = MemoryHost::new(root, 65536, b.revision, BTreeMap::new())
            .with_dependencies(BTreeMap::from([(uri.clone(), preview.text.into())]));
        Some(
            provider
                .query_with_dependency(
                    request,
                    &host,
                    &uri,
                    &Cancellation::default(),
                    LIMITS.entry_bytes,
                )
                .unwrap(),
        )
    };
    let first = page(&request).unwrap();
    assert!(first["nextCursor"].is_string());
    request["cursor"] = first["nextCursor"].clone();
    let second = page(&request).unwrap();
    for result in [&first, &second] {
        assert_eq!(result["status"], "partial");
        assert_eq!(result["complete"], false);
        assert_eq!(result["items"][0]["uri"], uri);
        assert_eq!(result["items"][0]["confidence"], "inferred");
    }
    assert_ne!(first["items"][0]["range"], second["items"][0]["range"]);
    assert!(second["nextCursor"].is_null());
    allowed.set(false);
    assert!(page(&request).is_none());
    allowed.set(true);
    archive(
        &path,
        &[("example/Api.java", SOURCE), ("example/Other.java", other)],
    );
    assert!(page(&request).is_none());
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

#[test]
fn implementation_reauthorizes_each_range_in_one_external_source() {
    use hyper_lsp_core::{
        Applied, Cancellation, Change, Confidence, Delivery, Error, Handle, HostServices, Item,
        Lease, Position, Range, Request, Result, Snapshot, Status,
    };
    use serde_json::json;
    use std::sync::{Arc, atomic::AtomicUsize, mpsc};

    struct Host {
        grant: Grant,
        binding: Binding,
        uri: String,
        reads: AtomicUsize,
        allow_second: bool,
        advance: bool,
    }

    impl HostServices for Host {
        fn has_manifest(&self) -> bool {
            true
        }
        fn read_dependency(&self, uri: &str) -> Result<Arc<str>> {
            assert_eq!(uri, self.uri);
            let first = self.reads.fetch_add(1, Ordering::SeqCst) == 0;
            self.grant
                .open(&self.binding, self.grant.ticket(), LIMITS, || {
                    first || self.allow_second
                })
                .map(|preview| preview.text.into())
                .map_err(|_| Error::Denied)
        }
        fn revision(&self) -> u64 {
            let changed = self.advance && self.reads.load(Ordering::SeqCst) >= 2;
            self.binding.revision + u64::from(changed)
        }
        fn read(&self, _: &str, _: &str) -> Result<Snapshot> {
            Err(Error::Denied)
        }
        fn reserve(&self, _: usize) -> Result<Lease> {
            Err(Error::Unavailable)
        }
        fn list(&self) -> Vec<String> {
            vec![]
        }
        fn subscribe(&self) -> Result<mpsc::Receiver<Applied>> {
            Err(Error::Unavailable)
        }
        fn apply(&self, _: &[Change]) -> Result<Applied> {
            Err(Error::Denied)
        }
        fn release(&self, _: Option<&str>) {}
    }

    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("org/example/demo/1.0/demo-1.0-sources.jar");
    let source =
        "package example; class Api {\r\n/*😀*/void run() {}\r\n/*😀*/void run(int i) {}\r\n}";
    archive(&path, &[("example/Api.java", source)]);
    let b = binding();
    let request: Request = serde_json::from_value(json!({
        "contract":"H1", "operation":"implementation", "revision":b.revision,
        "workspaceId":b.project, "sessionId":b.session, "requestId":"two-ranges",
        "limit":2
    }))
    .unwrap();
    for (allow_second, advance, expected) in [
        (true, false, Status::Ok),
        (false, false, Status::Error),
        (true, true, Status::Stale),
        (false, true, Status::Stale),
    ] {
        let grant = Grant::authorize(&b, &path, LIMITS, || true).unwrap();
        let uri = format!(
            "jar:file:///fixture/{}.jar!/example/Api.java",
            grant.ticket()
        );
        let host = Arc::new(Host {
            grant,
            binding: b.clone(),
            uri: uri.clone(),
            reads: AtomicUsize::new(0),
            allow_second,
            advance,
        });
        let handle = Handle {
            workspace: b.project.clone(),
            host: host.clone(),
        };
        let items = [1, 2]
            .map(|line| Item {
                uri: uri.clone(),
                range: Range {
                    start: Position {
                        line,
                        character: 11,
                    },
                    end: Position {
                        line,
                        character: 14,
                    },
                },
                name: "run".into(),
                kind: "method".into(),
                confidence: Confidence::Inferred,
                provider_id: "java".into(),
                detail: None,
                symbol_id: None,
                reason: None,
                parent_symbol_id: None,
            })
            .to_vec();
        let mut page = request.page(Status::Ok, items);
        page.complete = false;
        page.next_cursor = Some("more".into());
        let cancel = Cancellation::default();
        let result = Delivery::begin(&handle, &request, &cancel).finish(page.clone());
        assert_eq!(host.reads.load(Ordering::SeqCst), 2);
        assert_eq!(result.status, expected);
        if expected == Status::Ok {
            assert_eq!(result, page);
        } else {
            assert!(result.items.is_empty() && !result.complete && result.next_cursor.is_none());
        }
    }
}
