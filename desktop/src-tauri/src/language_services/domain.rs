//! One Core host for one authorized root. Runtime creation is lazy; no file discovery here.
use super::*;
use hyper_java_lsp::JavaFacts;
use hyper_lsp_core::shared::{Runtime, Session};
use hyper_rust_lsp::core::SharedRust;
use hyper_web_lsp::WebAnalysis;

pub struct Domain {
    rt: Runtime,
    // Public foreground use permanently excludes this runtime from Saved/Release
    // batches, even if a caller passes a different session identifier later.
    foreground: std::sync::atomic::AtomicBool,
    owner_budget: Arc<Budget>,
    memory_only: bool,
    root: PathBuf,
    base: String,
    java: Option<JavaFacts>,
    web: Option<WebAnalysis>,
    rust: Option<SharedRust>,
}
impl Domain {
    // Caller supplies an opaque grant identity, not a path or a renderer-controlled key.
    pub fn open(
        root: &Path,
        scope: &str,
        budget: Arc<Budget>,
        private_cache: Option<&Path>,
    ) -> Result<Self> {
        let root = root.canonicalize().map_err(|_| Error::Denied)?;
        if !root.is_dir() {
            return Err(Error::Denied);
        }
        let base = Url::from_directory_path(&root)
            .map_err(|_| Error::Denied)?
            .to_string();
        #[cfg(windows)]
        let cached = if let Some(dir) = private_cache {
            if !dir.is_absolute()
                || dir
                    .canonicalize()
                    .map_err(|_| Error::Denied)?
                    .starts_with(&root)
            {
                return Err(Error::Denied);
            }
            // Core admits writes against the real cache volume including its journal and slack.
            Some(Runtime::open_managed(
                scope,
                &base,
                budget.clone(),
                dir,
                0,
            )?)
        } else {
            None
        };
        #[cfg(not(windows))]
        let cached: Option<Runtime> = {
            let _ = private_cache;
            None
        };
        let memory_only = cached.is_none();
        let rt = match cached {
            Some(rt) => rt,
            None => Runtime::new(scope, &base, budget.clone())?,
        };
        Ok(Self {
            rt,
            foreground: false.into(),
            owner_budget: budget,
            memory_only,
            root,
            base,
            java: None,
            web: None,
            rust: None,
        })
    }
    pub(crate) fn memory_only(&self) -> bool {
        self.memory_only
    }
    pub(crate) fn belongs_to(&self, generation: &str) -> bool {
        self.rt.scope() == generation && self.storage_ready()
    }
    #[cfg(windows)]
    pub(crate) fn database_bytes(&self) -> Option<u64> {
        if self.memory_only() {
            return None;
        }
        self.rt.cache_stats().ok().map(|s| s.database_bytes)
    }
    pub fn storage_ready(&self) -> bool {
        #[cfg(windows)]
        {
            !self.memory_only() && self.rt.cache_stats().is_ok_and(|stats| stats.last_error.is_none())
        }
        #[cfg(not(windows))]
        {
            false
        }
    }
    pub fn revoke(&self) -> Result<()> {
        self.rt.try_revoke()
    }
    pub fn parses(&self) -> [usize; 3] {
        [
            self.java.as_ref().map_or(0, |p| p.parses()),
            self.web.as_ref().map_or(0, |p| p.parses()),
            self.rust.as_ref().map_or(0, |p| p.parses()),
        ]
    }
    #[cfg(windows)]
    pub fn stats(&self) -> Result<(u64, u64, u64)> {
        let s = self.rt.cache_stats()?;
        Ok((s.hits, s.misses, s.writes))
    }
    pub fn session(&self, id: &str) -> Result<Arc<Session>> {
        self.foreground.store(true, Ordering::Release);
        self.rt.session(id)
    }
    pub fn edit(
        &self,
        lang: Language,
        session: &str,
        name: &str,
        version: i64,
        text: Arc<str>,
    ) -> Result<()> {
        self.foreground.store(true, Ordering::Release);
        self.rt.apply(&[Change::Edit {
            session: session.into(),
            document: Document {
                uri: uri(lang, &self.root, name)?,
                version,
            },
            text,
        }])
    }
    pub(crate) fn edit_mappers(&self, session: &str, drafts: &Files) -> Result<()> {
        let edits = drafts
            .iter()
            .map(|(name, text)| {
                Ok(Change::Edit {
                    session: session.into(),
                    document: Document {
                        uri: uri(Language::Java, &self.root, name)?,
                        version: 2,
                    },
                    text: text.clone(),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        if !edits.is_empty() {
            self.rt.apply(&edits)?;
        }
        Ok(())
    }
    pub fn save(&self, lang: Language, files: &Files) -> Result<()> {
        self.foreground.store(true, Ordering::Release);
        let saved = files
            .iter()
            .map(|(name, text)| {
                Ok(Change::Saved {
                    uri: uri(lang, &self.root, name)?,
                    text: text.clone(),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        if !saved.is_empty() {
            self.rt.apply(&saved)?
        }
        Ok(())
    }
    pub(crate) fn install(&mut self, lang: Language, manifest: Option<&str>) -> Result<()> {
        match lang {
            Language::Java => {
                if self.java.is_none() {
                    // Reader admission is independent of source size. This lease
                    // covers working space for one extraction, never a file filter.
                    const JAVA_SCRATCH: usize = 16 * 1024 * 1024;
                    self.java = Some(JavaFacts::install_configured(
                        &self.rt,
                        JAVA_SCRATCH,
                        "desktop-v1",
                    )?)
                }
            }
            Language::Web => {
                if self.web.is_none() {
                    self.web = Some(WebAnalysis::install(&self.rt, &self.base, 2_000_000)?)
                }
            }
            Language::Rust => {
                if self.rust.is_none() {
                    let m = manifest.and_then(|m| m.parse::<toml::Table>().ok());
                    let library = m
                        .as_ref()
                        .and_then(|m| {
                            m.get("lib")
                                .and_then(|l| l.get("name"))
                                .or_else(|| m.get("package")?.get("name"))
                        })
                        .and_then(|n| n.as_str())
                        .unwrap_or("_unknown_")
                        .replace('-', "_");
                    self.rust = Some(SharedRust::install(
                        &self.rt, &self.base, &library,
                        2_000_000, // Per-file scratch floor. SharedRust sizes each extraction.
                    )?)
                }
            }
        }
        Ok(())
    }
    // A first visible Java relation reconciles the resident Java snapshot.
    // Share Core's saved-view transaction instead of a FULL commit per source.
    #[cfg(windows)]
    pub(crate) fn prepare_java_relations(
        &self, session: &Session, files: &Files, cancel: &Cancellation,
    ) -> Result<()> {
        let Some(java) = &self.java else { return Err(Error::Unavailable) };
        let mut views = Vec::new();
        let mut names = files.keys().filter(|name| name.ends_with(".java")).peekable();
        while let Some(name) = names.next() {
            if cancel.cancelled() { return Err(Error::Cancelled); }
            let path = uri(Language::Java, &self.root, name)?;
            views.push(session.view(java.analysis(), &path)?);
            if views.len() == 32 || names.peek().is_none() {
                if let Err(failure) = session.facts_batch_diagnosed(&views, cancel, 1) {
                    // The provider can still resolve a smaller projection.
                    if failure.stage == shared::BatchStage::Prepare
                        && failure.error == Error::BudgetExceeded { return Ok(()); }
                    if failure.stage != shared::BatchStage::Prepare { return Err(Error::Unavailable); }
                    return Err(failure.error);
                }
                views.clear();
            }
        }
        Ok(())
    }

    pub fn bind(
        &mut self,
        lang: Language,
        id: &str,
        s: Arc<Session>,
        manifest: Option<&str>,
    ) -> Result<Workspace> {
        self.bind_snapshot(lang, id, s, manifest, None)
    }
    pub(crate) fn bind_snapshot(
        &mut self,
        lang: Language,
        id: &str,
        s: Arc<Session>,
        manifest: Option<&str>,
        files: Option<Arc<dyn hyper_lsp_core::shared::WorkspaceFiles>>,
    ) -> Result<Workspace> {
        self.bind_prepared(lang, id, s, manifest, files, None)
    }
    pub(crate) fn bind_prepared(
        &mut self,
        lang: Language,
        id: &str,
        s: Arc<Session>,
        manifest: Option<&str>,
        files: Option<Arc<dyn hyper_lsp_core::shared::WorkspaceFiles>>,
        prepare: Option<&Cancellation>,
    ) -> Result<Workspace> {
        self.install(lang, manifest)?;
        let needs_manifest = files.is_some();
        if files.as_ref().is_some_and(|f| !f.current()) {
            return Err(Error::Stale);
        }
        #[cfg(windows)]
        let mut symbol_source = None;
        let mut routes = None;
        let extension: Arc<dyn hosted::HostedProvider>;
        let assistance: Arc<dyn editor::EditorProvider + Send + Sync>;
        let (provider, handle): (Arc<dyn LanguageProvider>, Handle) = match lang {
            Language::Java => {
                let java = self.java.as_ref().ok_or(Error::Unavailable)?;
                let mut provider = match files {
                    Some(f) => java.provider_with_files(s, f),
                    None => java.provider(s),
                };
                #[cfg(windows)]
                if let Some(cancel) = prepare {
                    if !provider.prepare_navigation(id, cancel)? {
                        return Err(Error::Unavailable);
                    }
                }
                #[cfg(windows)]
                if let Some(cancel) = prepare {
                    if provider.prepare_symbols(id, cancel)? {
                        symbol_source = Some(saved_symbols::Source::H1);
                    }
                }
                let p = Arc::new(provider);
                extension = p.clone();
                assistance = p.clone();
                routes = Some(http::Source::Java(p.clone()));
                let h = p.attach(self.rt.scope(), serde_json::Value::Null, SLICE)?;
                (p, h)
            }
            Language::Web => {
                let web = self.web.as_ref().ok_or(Error::Unavailable)?;
                let p = Arc::new(match files {
                    Some(f) => web.provider_with_files(s, f)?,
                    None => web.provider(s)?,
                });
                extension = p.clone();
                assistance = p.clone();
                #[cfg(windows)]
                if prepare.is_some() {
                    symbol_source = Some(saved_symbols::Source::H1);
                }
                routes = Some(http::Source::Web(p.clone()));
                let h = p.attach(self.rt.scope(), serde_json::Value::Null, SLICE)?;
                (p, h)
            }
            Language::Rust => {
                let rust = self.rust.as_ref().ok_or(Error::Unavailable)?;
                let (p, h) = match files {
                    Some(f) => rust.bind_with_files(s, f, SLICE)?,
                    None => rust.bind(s, SLICE)?,
                };
                #[cfg(windows)]
                if let Some(cancel) = prepare {
                    // Precompute relation coverage only on the clean background binding.
                    // A false result keeps the provider's full solver.
                    let _prepared = p.prepare_candidates(&h, id, cancel)?;
                    symbol_source = p.symbol_catalog(&h, id, cancel)?.map(saved_symbols::Source::Rust);
                }
                let p = Arc::new(p);
                extension = p.clone();
                assistance = p.clone();
                (p, h)
            }
        };
        // A provider bound to a released snapshot must forward the host
        // capability. Never turn a failed binding into a resident-only query.
        if needs_manifest && !handle.host.has_manifest() {
            provider.release(&handle, None, id);
            return Err(Error::Unavailable);
        }
        Ok(Workspace {
            assistance: Some(assistance),
            continuations: Default::default(),
            routes,
            extension,
            language: lang,
            root: self.root.clone(),
            id: self.rt.scope().into(),
            provider,
            handle,
            session: id.into(),
            generation: nonce(),
            pending: None,
            valid: true,
            _grant: None,
            #[cfg(windows)]
            symbol_source,
            shared: Some(self.rt.clone()),
        })
    }
}

// A detached runtime cannot be queried until the new session supplies its own
// authorized snapshot. Never carry over UI tickets, workers, overlays or paths
// as evidence of a fresh grant. A different input set takes the cold path.
pub struct Detached {
    inner: Domain,
    next: Arc<Session>,
    saved: Vec<String>,
    manifest: Option<Arc<str>>,
}
impl Domain {
    pub fn transfer(self, files: &Files, next_id: &str) -> Result<Detached> {
        // Core drops all memory facts with the last session. Attach the verified
        // successor before detaching the old session; never retain its overlays.
        let next = self.session(next_id)?;
        Ok(Detached {
            inner: self,
            next,
            saved: files.keys().cloned().collect(),
            manifest: files.get("Cargo.toml").cloned(),
        })
    }
}
impl Detached {
    pub fn revoke(&self) -> Result<()> {
        self.inner.revoke()
    }
    pub fn resume(self, root: &Path, files: &Files) -> Option<(Domain, Arc<Session>)> {
        if self.inner.root != root
            || self.manifest.as_ref() != files.get("Cargo.toml")
            || !self.saved.iter().eq(files.keys())
        {
            return None;
        }
        Some((self.inner, self.next))
    }
}

#[cfg(test)]
mod host_matrix;
pub mod rebuild;
