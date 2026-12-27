//! 只复用同一页中连续出现的目标。路径授权、草稿过滤和选区校验仍由调用方逐条执行。
use super::*;

pub(super) struct Targets<'a, T> {
    workspace: &'a Workspace,
    revision: u64,
    keep: fn(Snapshot) -> T,
    previous: Option<(Box<str>, T)>,
}

impl<'a, T> Targets<'a, T> {
    pub(super) fn new(workspace: &'a Workspace, revision: u64, keep: fn(Snapshot) -> T) -> Self {
        Self {
            workspace,
            revision,
            keep,
            previous: None,
        }
    }

    pub(super) fn check(&self) -> Result<()> {
        // BoundFiles::revision 同步复核 session 和授权清单，失效时返回 u64::MAX。
        if self.revision == u64::MAX || self.workspace.handle.revision() != self.revision {
            return Err(Error::Stale);
        }
        Ok(())
    }

    pub(super) fn read(&mut self, uri: &str) -> Result<&T> {
        self.check()?;
        if self
            .previous
            .as_ref()
            .is_none_or(|(key, _)| key.as_ref() != uri)
        {
            // 先释放上一份正文，再读下一份；普通候选只需记录已验证的 URI。
            self.previous = None;
            let snapshot = self.workspace.handle.read(&self.workspace.session, uri)?;
            if snapshot.revision != self.revision {
                return Err(Error::Stale);
            }
            self.previous = Some((uri.into(), (self.keep)(snapshot)));
        }
        Ok(&self.previous.as_ref().ok_or(Error::Stale)?.1)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use hyper_lsp_core::shared::WorkspaceFiles;
    use std::sync::atomic::AtomicBool;

    pub(crate) struct Sources {
        files: Files,
        reads: AtomicU64,
        revoked: AtomicBool,
    }
    impl Sources {
        pub(crate) fn new(files: Files) -> Self {
            Self {
                files,
                reads: 0.into(),
                revoked: false.into(),
            }
        }
    }

    impl WorkspaceFiles for Sources {
        fn visit(
            &self,
            cancel: &Cancellation,
            visit: &mut dyn FnMut(&str) -> Result<()>,
        ) -> Result<()> {
            for uri in self.files.keys() {
                if cancel.cancelled() {
                    return Err(Error::Cancelled);
                }
                visit(uri)?;
            }
            Ok(())
        }
        fn read(&self, uri: &str) -> Result<Arc<str>> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            self.files.get(uri).cloned().ok_or(Error::Denied)
        }
        fn current(&self) -> bool {
            !self.revoked.load(Ordering::SeqCst)
        }
    }

    #[test]
    fn web_manifest_keeps_drafts_private_and_rejects_revocation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let lang = Language::Web;
        let saved = "export class Saved {}";
        let draft = "export class Draft {}";
        let peer = "export class Peer {}";
        let sources = Arc::new(Sources::new(Files::from([
            (uri(lang, &root, "app.ts").unwrap(), saved.into()),
            (uri(lang, &root, "peer.ts").unwrap(), peer.into()),
        ])));
        let mut domain = domain::Domain::open(
            &root,
            "web-manifest",
            Arc::new(Budget::new(100_000_000)),
            None,
        )
        .unwrap();
        let editor = domain.session("editor").unwrap();
        let clean = domain.session("clean").unwrap();
        domain
            .edit(lang, "editor", "app.ts", 1, draft.into())
            .unwrap();
        let edited = domain
            .bind_snapshot(lang, "editor", editor, None, Some(sources.clone()))
            .unwrap();
        let saved_view = domain
            .bind_snapshot(lang, "clean", clean.clone(), None, Some(sources.clone()))
            .unwrap();
        let check = |view: &Workspace, path: &str, text: &str, name: &str| {
            let outline = view
                .outline(path, text, None, &|| 1, &Cancellation::default())
                .unwrap()
                .unwrap();
            assert!(outline.items.iter().any(|item| item["name"] == name));
        };
        check(&saved_view, "app.ts", saved, "Saved");
        check(&edited, "app.ts", draft, "Draft");
        check(&edited, "peer.ts", peer, "Peer");
        check(&saved_view, "app.ts", saved, "Saved");
        assert!(sources.reads.load(Ordering::SeqCst) > 0);
        sources.revoked.store(true, Ordering::SeqCst);
        assert_eq!(saved_view.handle.revision(), u64::MAX);
        assert_eq!(edited.handle.revision(), u64::MAX);
        assert!(matches!(
            domain.bind_snapshot(lang, "clean", clean, None, Some(sources)),
            Err(Error::Stale)
        ));
    }

    fn fixture(root: &Path) -> (Workspace, Arc<Sources>, String, String) {
        let root = root.canonicalize().unwrap();
        let a = source_uri(Language::Java, &root, "A.java").unwrap();
        let b = source_uri(Language::Java, &root, "B.java").unwrap();
        let sources = Arc::new(Sources {
            files: Files::from([
                (a.clone(), "interface A { void x(); void y(); }".into()),
                (
                    b.clone(),
                    "class B implements A { public void x() {} public void y() {} }".into(),
                ),
            ]),
            reads: 0.into(),
            revoked: false.into(),
        });
        let mut domain = domain::Domain::open(
            &root,
            "target-page",
            Arc::new(Budget::new(100_000_000)),
            None,
        )
        .unwrap();
        let session = domain.session("view").unwrap();
        let workspace = domain
            .bind_snapshot(Language::Java, "view", session, None, Some(sources.clone()))
            .unwrap();
        (workspace, sources, a, b)
    }

    #[test]
    fn candidates_read_one_repeated_target_per_page() {
        let temp = tempfile::tempdir().unwrap();
        let (mut workspace, sources, a, _) = fixture(temp.path());
        for _ in 0..2 {
            let pending = workspace
                .navigate(
                    "A.java",
                    Position {
                        line: 0,
                        character: 0,
                    },
                    &sources.files[&a],
                    Operation::DocumentSymbol,
                )
                .unwrap();
            let answer = pending.resolve();
            // 只计 Desktop 提交本页的读取；Core 的交付检查独立执行。
            let before = sources.reads.load(Ordering::SeqCst);
            let (rows, _) = workspace.candidates(answer).unwrap();
            assert!(rows.len() >= 3);
            assert!(rows.iter().all(|(path, _)| path == "A.java"));
            assert_eq!(sources.reads.load(Ordering::SeqCst) - before, 1);
        }
    }

    #[test]
    fn relations_check_each_target_permission_even_for_the_same_file() {
        let temp = tempfile::tempdir().unwrap();
        let (workspace, sources, a, _) = fixture(temp.path());
        let source = &sources.files[&a];
        let calls = std::cell::Cell::new(0);
        let page = workspace
            .outline_window(
                "A.java",
                source,
                Some(Range {
                    start: position(source, 0).unwrap(),
                    end: position(source, source.len()).unwrap(),
                }),
                &|| 1,
                &Cancellation::default(),
                outline::OutlineWindow::default(),
                |path| {
                    assert_eq!(path, "B.java");
                    calls.set(calls.get() + 1);
                    calls.get() <= 2
                },
            )
            .unwrap()
            .unwrap();
        assert_eq!(calls.get(), 3);
        assert_eq!(page.items.len(), 2);
        assert!(page.reason.is_some());
    }

    #[test]
    fn target_window_drops_previous_text_and_checks_revocation_even_on_hit() {
        let temp = tempfile::tempdir().unwrap();
        let (workspace, sources, a, b) = fixture(temp.path());
        let mut targets = Targets::new(&workspace, workspace.handle.revision(), |file| file);
        let before = sources.reads.load(Ordering::SeqCst);
        let references = Arc::strong_count(&sources.files[&a]);
        targets.read(&a).unwrap();
        targets.read(&a).unwrap();
        assert_eq!(Arc::strong_count(&sources.files[&a]), references + 1);
        targets.read(&b).unwrap();
        assert_eq!(Arc::strong_count(&sources.files[&a]), references);
        targets.read(&a).unwrap();
        sources.revoked.store(true, Ordering::SeqCst);
        assert_eq!(targets.read(&a).unwrap_err(), Error::Stale);
        assert_eq!(sources.reads.load(Ordering::SeqCst) - before, 3);
    }
}
