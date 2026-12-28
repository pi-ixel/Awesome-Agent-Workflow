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
