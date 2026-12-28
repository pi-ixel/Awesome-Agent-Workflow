//! One Core host for one authorized root. Runtime creation is lazy; no file discovery here.
use super::*;
use hyper_java_lsp::JavaFacts;
use hyper_lsp_core::shared::{Runtime, Session};
use hyper_rust_lsp::core::SharedRust;
use hyper_web_lsp::WebAnalysis;


struct Snapshot {
    sources: BTreeMap<String,(Arc<str>,[u8;32])>,
    live: Arc<dyn Fn(bool)->bool + Send + Sync>,
    generation: u64,
    reads: AtomicU64,
}
impl hyper_lsp_core::shared::WorkspaceFiles for Snapshot {
    fn current(&self)->bool { (self.live)(true) }
    fn trusted_epoch(&self)->Option<u64>{self.current().then_some(self.generation)}
    fn confirmed_digest(&self,k:&str)->Result<Option<[u8;32]>>{
        if !self.current(){return Err(Error::Stale)}
        Ok(Some(self.sources.get(k).ok_or(Error::Denied)?.1))
    }
    fn read(&self,k:&str)->Result<Arc<str>>{
        if !self.current(){return Err(Error::Stale)}
        self.reads.fetch_add(1,Ordering::Relaxed);
        Ok(self.sources.get(k).ok_or(Error::Denied)?.0.clone())
    }
    fn visit(&self,c:&Cancellation,f:&mut dyn FnMut(&str)->Result<()>)->Result<()>{
        for k in self.sources.keys(){
            if c.cancelled(){return Err(Error::Cancelled)}
            if !self.current(){return Err(Error::Stale)}
            f(k)?;
        }
        Ok(())
    }
}
type Witness=(Arc<Snapshot>,hyper_lsp_core::shared::CandidateScope);
pub struct Domain {
    proof: Option<Arc<std::sync::OnceLock<Witness>>>,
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
    pub(crate) fn retire_proof(&mut self){
        if self.proof.is_some(){eprintln!("RB retired");self.proof=Some(Arc::new(std::sync::OnceLock::new()));}
    }
    pub(crate) fn start_proof(&mut self,s:&Arc<Session>,id:&str,disk:&Files,live:Arc<dyn Fn(bool)->bool+Send+Sync>,generation:u64){
        if self.proof.is_some() || self.memory_only() || !self.storage_ready() {return}
        let Some(rust)=&self.rust else {return};
        let spec=rust.analysis().clone();
        let slot=Arc::new(std::sync::OnceLock::new());
        self.proof=Some(slot.clone());
        let root=self.root.clone();let files=disk.clone();let id=id.to_owned();let session=s.clone();
        std::thread::spawn(move||{
            use sha2::{Digest,Sha256};
            let rt=std::time::Instant::now();
            if !live(false){eprintln!("RB stale_start");return}
            let mut sources=BTreeMap::new();
            for (n,t) in files {
                let Ok(k)=uri(Language::Rust,&root,&n) else{return};
                let digest=Sha256::digest(t.as_bytes()).into();
                if sources.insert(k,(t,digest)).is_some(){return}
            }
            let snap=Arc::new(Snapshot{sources,live,generation,reads:AtomicU64::new(0)});
            let h=session.handle_with_files(snap.clone());
            let result=h.host.prepare_candidates(&id,&spec,&Cancellation::default());
            eprintln!("RB prepare={} files={} result={:?}",rt.elapsed().as_micros(),snap.sources.len(),result.as_ref().map(|v|v.is_some()));
            if let Ok(Some(w))=result && (snap.live)(false) {let _=slot.set((snap,w));}
        });
    }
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
            rust: None, proof:None,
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
        self.bind_preparing_java(lang, id, s, manifest, files, None)
    }
    pub(crate) fn bind_preparing_java(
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
                routes = Some(http::Source::Web(p.clone()));
                let h = p.attach(self.rt.scope(), serde_json::Value::Null, SLICE)?;
                (p, h)
            }
            Language::Rust => {
                let rust = self.rust.as_ref().ok_or(Error::Unavailable)?;
                let rt=std::time::Instant::now();
                let mut chosen=None;
                if files.is_none() && let Some(c)=prepare && let Some((snap,w))=self.proof.as_ref().and_then(|v|v.get()) {
                    if !(snap.live)(false){return Err(Error::Stale)}
                    let (provider,h)=rust.bind_with_files(s.clone(),snap.clone(),SLICE)?;
                    let bound=provider.rebind_candidates(&h,id,w,c);
                    eprintln!("RB bind={} result={bound:?} reads={}",rt.elapsed().as_micros(),snap.reads.load(Ordering::Relaxed));
                    if !(snap.live)(false){return Err(Error::Stale)}
                    if bound? {chosen=Some((provider,h))}
                }
                let (p, h) = if let Some(pair)=chosen{pair}else{match files {
                    Some(f) => rust.bind_with_files(s, f, SLICE)?,
                    None => rust.bind(s, SLICE)?,
                }};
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
