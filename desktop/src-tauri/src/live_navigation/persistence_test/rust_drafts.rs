use super::*;
use std::fs;

// Neither storage mode can treat the absence of a filesystem event as proof.
pub(super) fn run(durable: bool) {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let project = fixture.path().join("root");
    fs::create_dir_all(&data).unwrap();
    fs::create_dir_all(project.join("src")).unwrap();
    let root = project.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    let saved = "mod api;\nfn call(){api::first();}";
    let edited = "mod api;\nfn call(){api::other();}";
    let api = root.join("src/api.rs");
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='sample'\nversion='0.1.0'\nedition='2024'\n",
    )
    .unwrap();
    fs::write(root.join("src/lib.rs"), saved).unwrap();
    fs::write(&api, "pub fn first(){}\npub fn other(){}").unwrap();
    if durable {
        let local = fixture.path().join("local");
        fs::create_dir(&local).unwrap();
        lifecycle::set_profile(&data, &local);
    } else {
        lifecycle::policy(&data, None, false);
    }
    bind(
        data.clone(),
        json!({"project":project,"root":project,"related":[]}),
    )
    .unwrap();
    let scope = active().unwrap();
    let path = display_path(&root.join("src/lib.rs"));
    let dest = display_path(&api);
    let sync = |revision: u64, id: &str, text: &str| {
        scope
            .synchronize(json!({
                "revision":revision, "alive":[id], "changes":[{
                    "path":path, "docId":id, "bufferVersion":revision+1, "text":text
                }]
            }))
            .unwrap();
    };
    let query = |source: &str, line: u64| {
        let offset = source.find("api::").unwrap() + 6;
        let position = hyper_lsp_core::position(source, offset).unwrap();
        let ticket = scope.cancel();
        let epoch = scope.epoch.load(Ordering::Acquire);
        let page = scope
            .query(
                ticket,
                json!({
                    "op":"definition", "includeCandidates":false, "path":path,
                    "source":source, "position":position
                }),
                &Windows::default(),
                None,
            )
            .unwrap();
        assert_eq!(page["path"], dest, "{page}");
        assert_eq!(page["range"]["start"]["line"], line - 1, "{page}");
        let verify = json!({"op":"confirm","path":dest,"epoch":epoch});
        assert_eq!(scope.confirm(ticket, &verify).unwrap(), true);
        let cache = scope.cache.lock().unwrap();
        assert!(cache.inventory.is_none());
        let (domain, session) = cache.domain.as_ref().unwrap();
        assert_eq!(domain.memory_only(), !durable);
        (Arc::downgrade(session), domain.parses()[2], ticket, verify)
    };

    let outline = |text: &str| {
        let page = scope
            .query(
                scope.request.load(Ordering::Acquire),
                json!({"op":"outline","view":"active","path":path,"source":text}),
                &Windows::default(),
                Some((next_view(), Cancellation::default())),
            )
            .unwrap();
        assert_eq!(page["epoch"], scope.epoch.load(Ordering::Acquire));
        assert!(page["items"].is_array());
    };
    // Cold outlines must not fetch sibling sources.
    outline(saved);
    assert!(!scope.cache.lock().unwrap().disk.contains_key("src/api.rs"));

    let first = format!("{saved}\n// unsaved");
    let (base, saved_parses, _, _) = query(saved, 1);
    let saved_api = || Arc::downgrade(&scope.cache.lock().unwrap().disk["src/api.rs"]);
    let source = saved_api();
    sync(1, "a", &first);
    let (initial, cold, old, verify) = query(&first, 1);
    assert!(saved_parses > 0 && cold <= saved_parses + 1);
    assert!(base.ptr_eq(&initial));
    assert!(source.ptr_eq(&saved_api()));
    sync(2, "a", edited);
    assert!(scope.confirm(old, &verify).is_err());
    // The workbench requests the active file's outline before Ctrl+B.
    outline(edited);
    let (warm, parses, _, _) = query(edited, 2);
    assert!(
        initial.ptr_eq(&warm),
        "discarded the attached Rust session (cold={cold} warm={parses})"
    );
    assert!(
        (cold..=cold + 1).contains(&parses),
        "cold={cold} warm={parses}"
    );

    assert!(source.ptr_eq(&saved_api()));
    // Equal-length external replacement, no changed() notification.
    fs::write(&api, "pub fn other(){}\npub fn first(){}").unwrap();
    let next = format!("{edited}\n// changed");
    sync(3, "a", &next);
    outline(&next);
    let (external, _, _, _) = query(&next, 1);
    assert!(!warm.ptr_eq(&external));
    sync(4, "b", &next);
    let (reopened, _, prior_ticket, prior_verify) = query(&next, 1);
    assert!(!external.ptr_eq(&reopened));
    scope
        .synchronize(json!({"revision":5,"alive":[],"changes":[]}))
        .unwrap();
    assert!(scope.confirm(prior_ticket, &prior_verify).is_err());
    outline(saved);
    let (closed, clean_parses, _, _) = query(saved, 2);
    assert!(!reopened.ptr_eq(&closed));
    assert_eq!(fs::read_to_string(&path).unwrap(), saved);
    // Returning to disk must retire the overlay but keep validated saved facts.
    let before = saved_api();
    sync(6, "c", edited);
    let (dirty, dirty_parses, ticket, proof) = query(edited, 1);
    assert!(closed.ptr_eq(&dirty));
    assert!(dirty_parses > clean_parses);
    scope.synchronize(json!({"revision":7,"alive":[],"changes":[]})).unwrap();
    assert!(scope.confirm(ticket, &proof).is_err());
    assert!(scope.synchronize(json!({"revision":6,"alive":[],"changes":[]})).is_err());
    outline(saved);
    let (clean, after, _, _) = query(saved, 2);
    assert!(!dirty.ptr_eq(&clean));
    assert_eq!(after, dirty_parses, "clean handoff lost saved Rust facts");
    assert!(before.ptr_eq(&saved_api()));

    // A missed watcher notification must still invalidate the entire handoff.
    sync(8, "d", edited);
    let _ = query(edited, 1);
    fs::write(&api, "pub fn first(){}\npub fn other(){}").unwrap();
    scope.synchronize(json!({"revision":9,"alive":[],"changes":[]})).unwrap();
    outline(saved);
    let (_, _, ticket, verify) = query(saved, 1);
    assert!(!before.ptr_eq(&saved_api()));
    assert_eq!(fs::read_to_string(&path).unwrap(), saved);
    let removed =
        json!({"version":1,"recent":[],"favorites":[],"removedProjects":[{"path":project}]});
    workspace_will_change(&data, None, Some(&removed.to_string()));
    assert!(scope.confirm(ticket, &verify).is_err());
    assert!(scope.verify().is_err());
    drop(scope);
    shutdown();
    assert!(released());
}
