//! One Core host for one authorized root. Runtime creation is lazy; no file discovery here.
use super::*;
use hyper_java_lsp::JavaFacts;
use hyper_lsp_core::shared::{Runtime, Session};
use hyper_rust_lsp::core::SharedRust;
use hyper_web_lsp::WebAnalysis;

pub const JAVA_SOURCE_LIMIT: usize = 512 * 1024;

pub struct Domain {
    rt: Runtime,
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
            Some(Runtime::open_cached(
                scope,
                &base,
                budget.clone(),
                dir,
                100_000_000,
            )?)
        } else {
            None
        };
        #[cfg(not(windows))]
        let cached: Option<Runtime> = {
            let _ = private_cache;
            None
        };
        let rt = match cached {
            Some(rt) => rt,
            None => Runtime::new(scope, &base, budget)?,
        };
        Ok(Self {
            rt,
            root,
            base,
            java: None,
            web: None,
            rust: None,
        })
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
        self.rt.apply(&[Change::Edit {
            session: session.into(),
            document: Document {
                uri: uri(lang, &self.root, name)?,
                version,
            },
            text,
        }])
    }
    pub fn save(&self, lang: Language, files: &Files) -> Result<()> {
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
    fn install(&mut self, lang: Language, manifest: Option<&str>) -> Result<()> {
        match lang {
            Language::Java => {
                if self.java.is_none() {
                    // Java v0.1.2 checks 64 KiB + 32 bytes per source byte before
                    // extracting a file. A smaller lease fails the entire relation
                    // query on unrelated files. Core reserves scratch on demand
                    // against the shared budget and retains only the encoded facts.
                    const JAVA_SCRATCH: usize = 64 * 1024 + 32 * JAVA_SOURCE_LIMIT;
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
                        &self.rt, &self.base, &library, 2_000_000,
                    )?)
                }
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
        self.install(lang, manifest)?;
        let mut routes = None;
        let extension: Arc<dyn hosted::HostedProvider>;
        let (provider, handle): (Arc<dyn LanguageProvider>, Handle) = match lang {
            Language::Java => {
                let p = Arc::new(self.java.as_ref().unwrap().provider(s));
                extension = p.clone();
                routes = Some(http::Source::Java(p.clone()));
                let h = p.attach(self.rt.scope(), serde_json::Value::Null, SLICE)?;
                (p, h)
            }
            Language::Web => {
                let p = Arc::new(self.web.as_ref().unwrap().provider(s)?);
                extension = p.clone();
                routes = Some(http::Source::Web(p.clone()));
                let h = p.attach(self.rt.scope(), serde_json::Value::Null, SLICE)?;
                (p, h)
            }
            Language::Rust => {
                let (p, h) = self.rust.as_ref().unwrap().bind(s, SLICE)?;
                let p = Arc::new(p);
                extension = p.clone();
                (p, h)
            }
        };
        Ok(Workspace {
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

pub mod rebuild;
