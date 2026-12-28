//! Trusted Desktop host supplies a closed snapshot; UI requests cannot grant paths.
//! Serialize mutations, begin and commit on the host. Only Pending::resolve goes to a worker.
use hyper_java_lsp::JavaProvider;
use hyper_lsp_core::*;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};
use url::Url;

pub type Files = BTreeMap<String, Arc<str>>;
static NEXT: AtomicU64 = AtomicU64::new(1);
fn nonce() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}
const SLICE: usize = 20_000_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Language {
    Java,
    Web,
    Rust,
}
mod assistance;
pub(crate) use assistance::Continuations;
pub mod bounded;
pub mod domain;
pub mod grants;
pub mod http;
pub(crate) mod inventory;
mod mapper;
pub mod outline;
mod page_reads;
pub struct Workspace {
    assistance: Option<Arc<dyn editor::EditorProvider + Send + Sync>>,
    pub(crate) continuations: Continuations,
    shared: Option<shared::Runtime>,
    routes: Option<http::Source>,
    extension: Arc<dyn hosted::HostedProvider>,
    language: Language,
    root: PathBuf,
    id: String,
    provider: Arc<dyn LanguageProvider>,
    handle: Handle,
    session: String,
    generation: u64,
    pending: Option<Cancellation>,
    valid: bool,
    _grant: Option<Arc<Lease>>,
}

pub struct Pending {
    provider: Arc<dyn LanguageProvider>,
    handle: Handle,
    request: Request,
    token: Cancellation,
    generation: u64,
    _grant: Option<Arc<Lease>>,
}
pub struct Answer {
    generation: u64,
    request: Request,
    page: Page,
}
#[derive(Debug)]
pub struct Destination {
    pub path: String,
    pub range: Range,
    pub text: Arc<str>,
}

// Maven descriptors are workspace inputs, never Java source or navigation targets.
pub(crate) fn maven_model(name: &str) -> bool {
    name.rsplit('/').next() == Some("pom.xml")
}

// Only names from the authorized catalog can become Mapper inputs. A path
// match is necessary but not sufficient: H1 must recognize the document.
pub(crate) fn mapper_path(name: &str) -> bool {
    name.ends_with(".xml")
        && !maven_model(name)
        && ["src/main/resources/mapper/", "src/test/resources/mapper/"]
            .iter()
            .any(|prefix| name.starts_with(prefix) || name.contains(&format!("/{prefix}")))
}

// Only admit configuration that this Web provider can actually consume.
// A config reference cannot add a path outside the authorized file catalog.
// Nested tsconfig paths are relative to their own project, never the workspace root.
pub(crate) fn web_model(name: &str) -> bool {
    matches!(name, "tsconfig.json" | "pnpm-workspace.yaml")
        || (name.ends_with("/tsconfig.json")
            && !name.split('/').any(|part| {
                matches!(
                    part.to_ascii_lowercase().as_str(),
                    ".git"
                        | ".ssh"
                        | ".gnupg"
                        | ".aws"
                        | ".kube"
                        | ".azure"
                        | ".docker"
                        | "node_modules"
                )
            }))
        || matches!(
            name.rsplit('/').next(),
            Some("package.json" | ".prettierrc" | ".prettierrc.json")
        )
}

pub(crate) fn project_model(name: &str) -> bool {
    maven_model(name) || web_model(name)
}

fn source_uri(language: Language, root: &Path, name: &str) -> Result<String> {
    if project_model(name) {
        return Err(Error::Denied);
    }
    uri(language, root, name)
}

// Only normalize authorized, workspace-relative input names. No filesystem
// reads from user-provided URLs. In particular, dependency URIs never enter this map.
fn uri(language: Language, root: &Path, name: &str) -> Result<String> {
    let supported = match language {
        Language::Java => name.ends_with(".java") || maven_model(name) || mapper_path(name),
        Language::Web => {
            web_model(name)
                || [".ts", ".tsx", ".js", ".jsx", ".vue"]
                    .iter()
                    .any(|ext| name.ends_with(ext))
        }
        Language::Rust => name.ends_with(".rs") || name.rsplit('/').next() == Some("Cargo.toml"),
    };
    if !supported
        || name.contains(['\\', ':', '%', '?', '#', '\0'])
        || name
            .split('/')
            .any(|s| matches!(s, "" | "." | "..") || s.ends_with([' ', '.']))
    {
        return Err(Error::Denied);
    }
    let path = root.join(name);
    let mut ancestor = path.as_path();
    loop {
        match ancestor.symlink_metadata() {
            Ok(_) => {
                if ancestor.canonicalize().map_err(|_| Error::Denied)? != ancestor {
                    return Err(Error::Denied);
                }
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor.parent().ok_or(Error::Denied)?
            }
            _ => return Err(Error::Denied),
        }
    }
    Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| Error::Denied)
}
impl Workspace {
    // A fresh instance per canonical worktree + trusted configuration. All editor
    // views for that instance feed the same attached handle, including new buffers.
    pub fn attach(root: &Path, session: &str, files: Files, global: &Budget) -> Result<Self> {
        Self::for_language(Language::Java, root, session, files, global)
    }
    pub fn for_language(
        language: Language,
        root: &Path,
        session: &str,
        files: Files,
        global: &Budget,
    ) -> Result<Self> {
        Self::for_scope(
            language,
            root,
            session,
            files,
            global,
            format!("desktop-{}", nonce()),
            1,
        )
    }
    pub fn for_scope(
        language: Language,
        root: &Path,
        session: &str,
        files: Files,
        global: &Budget,
        id: String,
        revision: u64,
    ) -> Result<Self> {
        Self::configured(language, root, session, files, global, id, revision, &[])
    }
    /// Host-only. Invalidate and drop the old workspace before replacing the target.
    /// Never populate this from IPC, workspace metadata alone, or the host OS.
    pub fn trusted_rust(
        root: &Path,
        session: &str,
        files: Files,
        global: &Budget,
        targets: &[hyper_rust_lsp::core::TrustedLibraryTarget],
    ) -> Result<Self> {
        Self::configured(
            Language::Rust,
            root,
            session,
            files,
            global,
            format!("desktop-{}", nonce()),
            1,
            targets,
        )
    }
    #[allow(clippy::too_many_arguments)]
    fn configured(
        language: Language,
        root: &Path,
        session: &str,
        files: Files,
        global: &Budget,
        id: String,
        revision: u64,
        targets: &[hyper_rust_lsp::core::TrustedLibraryTarget],
    ) -> Result<Self> {
        let root = root.canonicalize().map_err(|_| Error::Denied)?;
        if !root.is_dir() || session.is_empty() {
            return Err(Error::Denied);
        }
        let base = Url::from_directory_path(&root).map_err(|_| Error::Denied)?;
        let grant = global.reserve(SLICE)?;
        let files = files
            .into_iter()
            .map(|(p, t)| Ok((uri(language, &root, &p)?, t)))
            .collect::<Result<_>>()?;
        let host = Arc::new(MemoryHost::new(base.as_str(), SLICE, revision, files));
        let mut routes = None;
        let extension: Arc<dyn hosted::HostedProvider>;
        let provider: Arc<dyn LanguageProvider> = match language {
            Language::Java => {
                let java = Arc::new(JavaProvider::new(&id, host));
                extension = java.clone();
                routes = Some(http::Source::Java(java.clone()));
                java
            }
            Language::Web => {
                let web = Arc::new(hyper_web_lsp::create_provider(
                    host,
                    serde_json::json!({"rootUri":base.as_str()}),
                ));
                extension = web.clone();
                routes = Some(http::Source::Web(web.clone()));
                web
            }
            Language::Rust => {
                let rust = Arc::new(hyper_rust_lsp::core::create_provider_with_targets(
                    host,
                    base.as_str(),
                    targets,
                )?);
                extension = rust.clone();
                rust
            }
        };
        let handle = provider.attach(&id, serde_json::Value::Null, SLICE)?;
        Ok(Self {
            assistance: None,
            continuations: Default::default(),
            routes,
            extension,
            language,
            root,
            id,
            provider,
            handle,
            session: session.into(),
            generation: nonce(),
            pending: None,
            valid: true,
            _grant: Some(Arc::new(grant)),
            shared: None,
        })
    }
    pub fn cancel(&mut self) {
        self.generation = nonce();
        if let Some(c) = self.pending.take() {
            c.cancel()
        }
    }
    // The existing panel watcher can report only a dirty id. Block all delivery
    // until the trusted host supplies a reconciled base snapshot.
    pub fn invalidate(&mut self) {
        self.cancel();
        self.valid = false
    }
    pub fn reconcile(&mut self, base: Files) -> Result<()> {
        self.invalidate();
        let files = base
            .into_iter()
            .map(|(p, t)| Ok((uri(self.language, &self.root, &p)?, t)))
            .collect::<Result<_>>()?;
        self.provider
            .apply(&self.handle, &[Change::Rescan { files }])?;
        self.valid = true;
        Ok(())
    }
    pub fn activate(&mut self, session: &str) -> Result<()> {
        self.cancel();
        if session.is_empty() {
            self.valid = false;
            return Err(Error::Denied);
        }
        self.session = session.into();
        Ok(())
    }
    pub fn release_session(&mut self, session: &str) {
        self.cancel();
        self.provider
            .release(&self.handle, Some(session), "last view closed");
        if self.session == session {
            self.session.clear()
        }
    }
    pub fn overlay(
        &mut self,
        session: &str,
        path: &str,
        edit: Option<(i64, Arc<str>)>,
    ) -> Result<()> {
        self.cancel();
        let update = || {
            let uri = uri(self.language, &self.root, path)?;
            let change = match edit {
                Some((version, text)) => Change::Edit {
                    session: session.into(),
                    document: Document { uri, version },
                    text,
                },
                None => Change::Close {
                    session: session.into(),
                    uri,
                },
            };
            if let Some(rt) = &self.shared {
                rt.apply(&[change])?;
            } else {
                self.provider.apply(&self.handle, &[change])?;
            }
            Ok(())
        };
        let res = update();
        if res.is_err() {
            self.valid = false
        }
        res
    }
    pub fn begin(&mut self, path: &str, position: Position, rendered: &str) -> Result<Pending> {
        self.navigate(path, position, rendered, Operation::Definition)
    }
    pub fn navigate(
        &mut self,
        path: &str,
        position: Position,
        rendered: &str,
        operation: Operation,
    ) -> Result<Pending> {
        if !matches!(
            operation,
            Operation::Definition
                | Operation::TypeDefinition
                | Operation::Implementation
                | Operation::References
                | Operation::Hover
                | Operation::DocumentSymbol
        ) {
            return Err(Error::Invalid);
        }
        self.cancel();
        if !self.valid || self.session.is_empty() {
            return Err(Error::Stale);
        }
        let uri = source_uri(self.language, &self.root, path)?;
        let snap = self.handle.read(&self.session, &uri)?;
        if snap.text.as_ref() != rendered {
            return Err(Error::Stale);
        }
        let token = Cancellation::default();
        self.pending = Some(token.clone());
        let request = Request {
            contract: "H1".into(),
            request_id: self.generation.to_string(),
            workspace_id: self.id.clone(),
            session_id: self.session.clone(),
            revision: snap.revision,
            operation,
            document: Some(Document {
                uri,
                version: snap.version,
            }),
            position: (operation != Operation::DocumentSymbol).then_some(position),
            query: None,
            include_declaration: (operation == Operation::References).then_some(false),
            limit: Some(if operation == Operation::DocumentSymbol {
                200
            } else {
                50
            }),
            cursor: None,
        };
        let handle = self
            .provider
            .attach(&self.id, serde_json::Value::Null, SLICE)?;
        Ok(Pending {
            _grant: self._grant.clone(),
            provider: self.provider.clone(),
            handle,
            request,
            token,
            generation: self.generation,
        })
    }
    pub fn symbols(&mut self, query: &str) -> Result<Pending> {
        if !self.valid || self.session.is_empty() || query.trim().is_empty() || query.len() > 512 {
            return Err(Error::Invalid);
        }
        self.cancel();
        let token = Cancellation::default();
        self.pending = Some(token.clone());
        let request = Request {
            contract: "H1".into(),
            request_id: self.generation.to_string(),
            workspace_id: self.id.clone(),
            session_id: self.session.clone(),
            revision: self.handle.revision(),
            operation: Operation::WorkspaceSymbol,
            document: None,
            position: None,
            query: Some(query.into()),
            include_declaration: None,
            limit: Some(100),
            cursor: None,
        };
        Ok(Pending {
            provider: self.provider.clone(),
            handle: self
                .provider
                .attach(&self.id, serde_json::Value::Null, SLICE)?,
            token,
            request,
            generation: self.generation,
            _grant: self._grant.clone(),
        })
    }
    pub fn candidates(&mut self, answer: Answer) -> Result<(Vec<(String, Item)>, bool)> {
        let (request, page) = self.accept(answer)?;
        // Definition pages expose coverage and pagination separately.
        // Preserve the original single-page flag for legacy candidate consumers.
        let complete = page.complete
            && page.status == Status::Ok
            && (matches!(
                request.operation,
                Operation::TypeDefinition | Operation::Definition
            ) || (request.cursor.is_none() && page.next_cursor.is_none()));
        let mut rows = vec![];
        let mut targets = page_reads::Targets::new(self, request.revision, |_| ());
        for item in page.items {
            let path = self.target_path(&item)?;
            targets.read(&item.uri)?;
            rows.push((path, item));
        }
        targets.check()?;
        Ok((rows, complete))
    }
    fn accept(&mut self, answer: Answer) -> Result<(Request, Page)> {
        let Answer {
            generation,
            request,
            page,
        } = answer;
        if !self.valid
            || generation != self.generation
            || request.session_id != self.session
            || request.workspace_id != self.id
            || request.revision != self.handle.revision()
        {
            return Err(Error::Stale);
        }
        self.cancel();
        Ok((request, page))
    }
    pub fn commit(&mut self, answer: Answer) -> Result<Option<Destination>> {
        let (request, page) = self.accept(answer)?;
        if !matches!(
            request.operation,
            Operation::Definition | Operation::Implementation | Operation::TypeDefinition
        ) {
            return Err(Error::Invalid);
        }
        if request.operation == Operation::Definition {
            check_page_status(page.status)?;
        }
        let Some(item) = page.direct(&request) else {
            return Ok(None);
        };
        let path = self.target_path(item)?;
        let mut targets = page_reads::Targets::new(self, request.revision, |snap| snap.text);
        let text = targets.read(&item.uri)?.clone();
        targets.check()?;
        Ok(Some(Destination {
            path,
            range: item.range,
            text,
        }))
    }
    fn target_path(&self, item: &Item) -> Result<String> {
        self.resolve_path(&item.uri)
    }
    pub fn resolve_path(&self, value: &str) -> Result<String> {
        let url = Url::parse(value).map_err(|_| Error::Denied)?;
        let target = url.to_file_path().map_err(|_| Error::Denied)?;
        let base = Url::from_directory_path(&self.root)
            .map_err(|_| Error::Denied)?
            .to_file_path()
            .map_err(|_| Error::Denied)?;
        let path = target
            .strip_prefix(&base)
            .map_err(|_| Error::Denied)?
            .to_str()
            .ok_or(Error::Denied)?
            .replace('\\', "/");
        if source_uri(self.language, &self.root, &path)? != value {
            return Err(Error::Denied);
        }
        Ok(path)
    }
}
impl Drop for Workspace {
    fn drop(&mut self) {
        self.cancel();
        if self.shared.is_none() {
            self.provider.release(&self.handle, None, "scope revoked")
        }
    }
}
impl Answer {
    /// Inspect the same page used for commit. Never infer uniqueness from row count.
    pub(crate) fn allows_direct(&self) -> bool {
        self.page.direct(&self.request).is_some()
    }
    pub(crate) fn reason(&self) -> Option<&str> {
        self.page.reason.as_deref()
    }
    pub fn status(&self) -> Status {
        self.page.status
    }
}
// A failed H1 query is not an empty page, including for the legacy single-target API.
fn check_page_status(status: Status) -> Result<()> {
    match status {
        Status::Ok | Status::Partial => Ok(()),
        Status::BudgetExceeded => Err(Error::BudgetExceeded),
        Status::Stale => Err(Error::Stale),
        Status::Cancelled => Err(Error::Cancelled),
        Status::Unsupported | Status::Error => Err(Error::Unavailable),
    }
}

impl Pending {
    pub fn cancellation(&self) -> Cancellation {
        self.token.clone()
    }
    /// Resolve one H1 page. Multi-page consumers use resolve_page to obtain
    /// validated adjacent offsets without accumulating the entire symbol table.
    pub fn resolve(self) -> Answer {
        self.resolve_request(self.request.clone())
    }

    fn resolve_request(&self, request: Request) -> Answer {
        #[cfg(test)]
        let provider_start = std::time::Instant::now();
        let page = collect(self.provider.as_ref(), &self.handle, &request, &self.token);
        #[cfg(test)]
        if request.operation == Operation::Definition && std::env::var("EDITOR_UI_MODE").as_deref() == Ok("editor-off") {
            eprintln!("AB provider=definition rev={} elapsed_us={} cancelled={}",request.revision,provider_start.elapsed().as_micros(),self.token.cancelled());
        }
        Answer {
            generation: self.generation,
            request,
            page,
        }
    }

    /// H1 游标不跨请求暴露。只保留当前页和相邻偏移，按同一份快照重放到目标页。
    pub fn resolve_page(self, offset: usize) -> Result<(Answer, Option<usize>, Option<usize>)> {
        if !matches!(
            self.request.operation,
            Operation::DocumentSymbol
                | Operation::Definition
                | Operation::Implementation
                | Operation::References
                | Operation::Hover
                | Operation::TypeDefinition
        ) {
            return Err(Error::Invalid);
        }
        let mut request = self.request.clone();
        let mut at = 0usize;
        let mut previous = None;
        let mut checkpoint = None;
        let mut steps = 0usize;
        loop {
            if self.token.cancelled() {
                return Err(Error::Cancelled);
            }
            let answer = self.resolve_request(request.clone());
            let page = &answer.page;
            check_page_status(page.status)?;
            let next = if let Some(cursor) = page.next_cursor.as_deref() {
                // 按 2 的幂保存检查点检测环，避免随页数累积令牌。
                if cursor.is_empty()
                    || page.items.is_empty()
                    || Some(cursor) == request.cursor.as_deref()
                    || Some(cursor) == checkpoint.as_deref()
                {
                    return Err(Error::Invalid);
                }
                steps += 1;
                if steps.is_power_of_two() {
                    checkpoint = Some(cursor.to_owned());
                }
                Some(at.checked_add(page.items.len()).ok_or(Error::Invalid)?)
            } else {
                None
            };
            if at == offset {
                return Ok((answer, previous, next));
            }
            previous = Some(at);
            at = next.filter(|n| *n <= offset).ok_or(Error::Stale)?;
            request.cursor = answer.page.next_cursor;
        }
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        self.provider.release(&self.handle, None, "query released")
    }
}
pub mod search;

#[test]
fn pom_uri_is_an_input_only_for_its_authorized_java_workspace() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    for name in ["pom.xml", "app/pom.xml"] {
        assert!(uri(Language::Java, &root, name).is_ok());
        assert!(source_uri(Language::Java, &root, name).is_err());
        assert!(uri(Language::Web, &root, name).is_err());
        assert!(uri(Language::Rust, &root, name).is_err());
    }
    for name in [
        "other.xml",
        "lib/notpom.xml",
        "lib/POM.XML",
        "../pom.xml",
        "file:///outside/pom.xml",
        "/absolute/pom.xml",
        "lib/%2e%2e/pom.xml",
    ] {
        assert!(uri(Language::Java, &root, name).is_err(), "{name}");
    }
}

#[cfg(test)]
mod type_definition_tests;

#[test]
fn web_config_uris_are_inputs_only_and_do_not_admit_arbitrary_json() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    for name in [
        "tsconfig.json",
        "nested/tsconfig.json",
        "nested/client/tsconfig.json",
        "pnpm-workspace.yaml",
        "package.json",
        "app/package.json",
        ".prettierrc",
        "lib/.prettierrc.json",
    ] {
        assert!(uri(Language::Web, &root, name).is_ok(), "{name}");
        assert!(source_uri(Language::Web, &root, name).is_err());
        assert!(uri(Language::Java, &root, name).is_err());
        assert!(uri(Language::Rust, &root, name).is_err());
    }
    for name in [
        "tsconfig.build.json",
        "nested/tsconfig.build.json",
        "nested/jsconfig.json",
        "nested/.SSH/tsconfig.json",
        ".aws/tsconfig.json",
        "nested/node_modules/tsconfig.json",
        "../tsconfig.json",
        "nested/pnpm-workspace.yaml",
        "jsconfig.json",
        "package-lock.json",
        ".prettier",
        ".PRETTIERRC",
        ".prettierrc.yaml",
        "file:///outside/package.json",
        "/absolute/package.json",
        "../package.json",
        "lib/%2e%2e/package.json",
        "app//package.json",
    ] {
        assert!(uri(Language::Web, &root, name).is_err(), "{name}");
    }
}

#[test]
fn legacy_definition_does_not_turn_stale_or_cancelled_pages_into_no_match() {
    let tmp = tempfile::tempdir().unwrap();
    let mut domain = domain::Domain::open(
        tmp.path(),
        "legacy-definition",
        Arc::new(Budget::new(100_000_000)),
        None,
    )
    .unwrap();
    let session = domain.session("editor").unwrap();
    let source = "class Caller { Api api; void call(Long id){ api.run(id); } }";
    let files = Files::from([
        ("Caller.java".into(), source.into()),
        (
            "Api.java".into(),
            "interface Api { void run(Long id); }".into(),
        ),
    ]);
    domain.save(Language::Java, &files).unwrap();
    let mut workspace = domain.bind(Language::Java, "editor", session, None).unwrap();
    let point = position(source, source.find("run").unwrap()).unwrap();
    let revision = workspace.handle.revision();
    let pending = workspace.begin("Caller.java", point, source).unwrap();
    pending.cancellation().cancel();
    let cancelled = pending.resolve();
    assert_eq!(cancelled.status(), Status::Cancelled);
    assert!(matches!(workspace.commit(cancelled), Err(Error::Cancelled)));

    for status in [
        Status::Ok,
        Status::Partial,
        Status::Stale,
        Status::Cancelled,
        Status::BudgetExceeded,
        Status::Error,
        Status::Unsupported,
    ] {
        let mut answer = workspace
            .begin("Caller.java", point, source)
            .unwrap()
            .resolve();
        // Isolate the provider response from the host generation check.
        answer.page = answer.request.page(status, Vec::new());
        if status == Status::Partial {
            answer.page.reason = Some("incomplete coverage".into());
        }
        let result = workspace.commit(answer);
        match status {
            Status::Ok | Status::Partial => assert!(matches!(result, Ok(None))),
            Status::Stale => assert!(matches!(result, Err(Error::Stale))),
            Status::Cancelled => assert!(matches!(result, Err(Error::Cancelled))),
            Status::BudgetExceeded => assert!(matches!(result, Err(Error::BudgetExceeded))),
            Status::Error | Status::Unsupported => {
                assert!(matches!(result, Err(Error::Unavailable)))
            }
        }
    }

    // No source edits or session reset: a fresh request must still reach the
    // exact target after the provider reported stale or failed.
    let pending = workspace.begin("Caller.java", point, source).unwrap();
    let (page, previous, next) = pending.resolve_page(0).unwrap();
    assert!(previous.is_none() && next.is_none());
    assert!(page.allows_direct());
    let (items, complete) = workspace.candidates(page).unwrap();
    assert!(complete);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].0, "Api.java");

    let fresh = workspace
        .begin("Caller.java", point, source)
        .unwrap()
        .resolve();
    assert_eq!(fresh.request.revision, revision);
    let dest = workspace.commit(fresh).unwrap().unwrap();
    assert_eq!(dest.path, items[0].0);
    assert_eq!(dest.range, items[0].1.range);
    assert_eq!(dest.text.as_ref(), "interface Api { void run(Long id); }");
}
