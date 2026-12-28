use super::*;
use std::fs;

#[test]
fn background_facts_require_disk_evidence_without_touching_the_live_draft() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    let create = || {
        Domain::open(
            root.path(),
            "batch-owner",
            budget.clone(),
            Some(cache.path()),
        )
        .unwrap()
    };
    let saved = "export class Saved {}";
    let draft = "export class Unsaved {}";
    let names = ["a.ts".to_owned(), "b.ts".to_owned()];
    for name in &names {
        fs::write(root.path().join(name), saved).unwrap();
    }
    let web = |_: &str| Some(Language::Web);
    let c = Cancellation::default();
    {
        let mut d = create();
        let ui = d.session("ui").unwrap();
        d.save(Language::Web, &[("a.ts".into(), saved.into())].into())
            .unwrap();
        d.install(Language::Web, None).unwrap();
        d.edit(Language::Web, "ui", "a.ts", 2, draft.into())
            .unwrap();
        let rev = ui.revision();
        let file = uri(Language::Web, &d.root, "a.ts").unwrap();
        let run = |d: &mut Domain| d.index_batch("job", &names, web, &budget, &c, || true);
        assert!(run(&mut d).unwrap().complete());
        assert_eq!(d.stats().unwrap().2, 2);
        let again = run(&mut d).unwrap();
        assert_eq!((again.analyzed, again.indexed), (2, 1));
        assert!(
            !again.complete(),
            "resident memory hit is not disk evidence"
        );
        assert_eq!(
            d.index_saved_batch("job", &names, web, &budget, &c, || true)
                .unwrap_err(),
            Error::Conflict
        );
        fs::write(root.path().join("a.ts"), "export class Other {}").unwrap();
        assert_eq!(run(&mut d).unwrap_err(), Error::Stale);
        assert_eq!(ui.revision(), rev);
        let current = ui.read("ui", &file).unwrap();
        assert_eq!((current.version, current.text.as_ref()), (2, draft));
        assert!(matches!(
            ui.read("ui", &uri(Language::Web, &d.root, "b.ts").unwrap()),
            Err(Error::Missing)
        ));
    }
    assert_eq!(budget.in_use(), 0);
    {
        let mut d = create();
        let run = |d: &mut Domain, files: &[String]| {
            d.index_saved_batch("job", files, web, &budget, &c, || true)
        };
        assert_eq!(
            run(&mut d, &["../outside.ts".into()]).unwrap_err(),
            Error::Denied
        );
        assert_eq!(
            run(&mut d, &vec!["x.ts".to_string(); 33]).unwrap_err(),
            Error::Invalid
        );
        assert_eq!(
            d.index_saved_batch("job", &names, web, &budget, &c, || false)
                .unwrap_err(),
            Error::Stale
        );
        let changed = run(&mut d, &names).unwrap();
        assert!(changed.complete());
        assert_eq!(changed.parses, [0, 1, 0]);
        assert_eq!(changed.batches, 1);
        assert_eq!(run(&mut d, &names).unwrap().parses, [0, 0, 0]);
        c.cancel();
        assert_eq!(run(&mut d, &names).unwrap_err(), Error::Cancelled);
    }
    assert_eq!(budget.in_use(), 0);
}

#[test]
fn java_and_authorized_mapper_reopen_together_and_only_changed_xml_rebuilds() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    let open = || Domain::open(root.path(), "mapper-cache", budget.clone(), Some(cache.path())).unwrap();
    let java = "src/main/java/demo/UserMapper.java";
    let xml = "src/main/resources/mapper/user/UserMapper.xml";
    let write = |name: &str, text: &str| {
        let path = root.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write(java, "package demo; public interface UserMapper { String find(); }");
    write(xml, r#"<mapper namespace="demo.UserMapper"><select id="find">SELECT 1</select></mapper>"#);
    let names = [java.to_owned(), xml.to_owned()];
    let cancel = Cancellation::default();
    let classify = |_: &str| Some(Language::Java);
    let pass = |d: &mut Domain| {
        let report = d.index_saved_batch("job", &names, classify, &budget, &cancel, || true).unwrap();
        assert!(report.complete(), "{report:?}");
        assert_eq!((report.analyzed, report.indexed), (2, 2));
    };
    {
        let mut cold = open();
        pass(&mut cold);
        assert_eq!(cold.stats().unwrap().2, 2);
    }
    {
        let mut warm = open();
        pass(&mut warm);
        let (hits, _, writes) = warm.stats().unwrap();
        assert_eq!((hits, writes), (2, 0));
        assert_eq!(warm.parses(), [0; 3]);
    }
    write(xml, r#"<mapper namespace="demo.UserMapper"><select id="find">SELECT 2</select></mapper>"#);
    let mut changed = open();
    pass(&mut changed);
    let (hits, _, writes) = changed.stats().unwrap();
    assert_eq!((hits, writes), (1, 1));
    for excluded in ["pom.xml", "src/main/resources/other/Private.xml"] {
        write(excluded, "<project/>");
        let rejected = changed.index_saved_batch("blocked", &[excluded.into()], classify, &budget, &cancel, || true);
        assert!(matches!(rejected, Err(Error::Denied)));
    }

    // A durable hit is not permission to reuse the revoked catalog.
    let before = changed.stats().unwrap();
    let only_mapper = &names[1..];
    let expired = changed.index_saved_batch(
        "expired", only_mapper, classify, &budget, &cancel, || false,
    );
    assert!(matches!(expired, Err(Error::Stale)));
    let stopped = Cancellation::default();
    stopped.cancel();
    let cancelled = changed.index_saved_batch(
        "cancelled", only_mapper, classify, &budget, &stopped, || true,
    );
    assert!(matches!(cancelled, Err(Error::Cancelled)));
    assert_eq!(changed.stats().unwrap(), before);
    drop(changed);
    assert_eq!(budget.in_use(), 0);
}
