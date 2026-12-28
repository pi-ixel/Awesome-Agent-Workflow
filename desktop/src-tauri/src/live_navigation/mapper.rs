//! Admit only catalogued Mapper resources recognized by the pinned Java H1 provider.
use super::*;

pub(super) fn navigation_language(name: &str) -> Option<Language> {
    if mapper_path(name) {
        settings::enabled(Language::Java).then_some(Language::Java)
    } else {
        language(name)
    }
}

use crate::language_services::inventory::ProbeFiles;
use hyper_lsp_core::shared::WorkspaceFiles;

// Existing providers keep their immutable manifest. Only the Java binding
// sees the additional verified resource URIs, without cloning the base index.
struct WithMappers(Arc<Inventory>, Arc<Inventory>);

impl WorkspaceFiles for WithMappers {
    fn visit(
        &self,
        cancel: &Cancellation,
        visitor: &mut dyn FnMut(&str) -> hyper_lsp_core::Result<()>,
    ) -> hyper_lsp_core::Result<()> {
        self.0.enumerate_with(&self.1, cancel, visitor)
    }

    fn read(&self, uri: &str) -> hyper_lsp_core::Result<Arc<str>> {
        if mapper_path(uri) {
            self.1.read(uri)
        } else {
            self.0.read(uri)
        }
    }

    fn current(&self) -> bool {
        self.0.current() && self.1.current()
    }
}

pub(super) fn manifest(
    lang: Language,
    inventory: &Option<Arc<Inventory>>,
    resources: &Option<Arc<Inventory>>,
) -> Option<Arc<dyn WorkspaceFiles>> {
    let base = inventory.as_ref()?.clone();
    if lang == Language::Java
        && let Some(extra) = resources
    {
        return Some(Arc::new(WithMappers(base, extra.clone())));
    }
    Some(base)
}

impl Scope {
    pub(super) fn activate_mappers(
        &self,
        cache: &mut Cache,
        lane: QueryLane<'_>,
        epoch: u64,
        windows: &Windows,
    ) -> Result<()> {
        let root = self.root.as_path();
        let (mut dirty, mut editor) = self.overlays(windows, root, false)?;
        dirty.retain(|name, _| mapper_path(name) && cache.deferred_mappers.contains(name));
        let files = Arc::new(
            Inventory::capture(
                root,
                &cache.deferred_mappers,
                input_language,
                self.epoch.clone(),
                epoch,
                self.reads.clone(),
                || self.check_lane(lane, epoch).is_ok(),
            )
            .map_err(query_error)?,
        );
        let budget = BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000)));
        // Only the streamed Java binding must be replaced when this manifest
        // changes. Release its attachment before allocating the probe, keeping
        // the shared domain, session, drafts and other providers intact.
        if cache.inventory.is_some() {
            cache.workers.retain(|(lang, _)| *lang != Language::Java);
        }
        let mut accepted = Vec::new();
        let mut retry = Vec::new();
        let mut incomplete = false;
        {
            // Use one transient H1 manifest. DocumentSymbol reads only the
            // requested document. Never publish an unclassified XML to Java.
            let id = format!("mapper-{}", uuid::Uuid::new_v4());
            let mut domain = Domain::open(root, &id, budget.clone(), None).map_err(query_error)?;
            let session = domain.session(&self.key).map_err(query_error)?;
            domain
                .edit_mappers(&self.key, &dirty)
                .map_err(query_error)?;
            let probe = domain
                .bind_snapshot(
                    Language::Java,
                    &self.key,
                    session,
                    None,
                    Some(Arc::new(ProbeFiles {
                        inventory: files.clone(),
                        budget: budget.clone(),
                    })),
                )
                .map_err(query_error)?;
            let cancel = self.reads.current_token().map_err(query_error)?;
            for name in &cache.deferred_mappers {
                self.check_lane(lane, epoch)?;
                let result = (|| {
                    use hyper_lsp_core::Error;
                    let mut recognized = false;
                    let mut empty = true;
                    let complete = probe.visit_mapper_symbols(name, None, &cancel, |item| {
                        empty = false;
                        recognized |= item.detail.as_deref().is_some_and(|s| !s.trim().is_empty());
                    })?;
                    if empty && !complete {
                        return Err(Error::Invalid);
                    }
                    Ok(recognized)
                })();
                self.check_lane(lane, epoch)?;
                match result {
                    Ok(true) => accepted.push(name.clone()),
                    Ok(false) => {}
                    Err(hyper_lsp_core::Error::Invalid) => incomplete = true,
                    Err(hyper_lsp_core::Error::BudgetExceeded) => retry.push(name.clone()),
                    Err(error) => return Err(query_error(error)),
                }
            }
        }
        let mut files = Arc::try_unwrap(files).map_err(|_| STALE)?;
        let keep: std::collections::BTreeSet<_> = accepted.iter().collect();
        for name in &cache.deferred_mappers {
            if !keep.contains(name) {
                files.exclude(Language::Java, name).map_err(query_error)?;
                dirty.remove(name);
            }
        }
        self.verify()?;
        self.check_lane(lane, epoch)?;
        if !accepted.is_empty() {
            if let Some(existing) = &cache.mapper_sources {
                files.include_verified(existing).map_err(query_error)?;
            }
            if let Some((domain, _)) = &cache.domain {
                domain
                    .edit_mappers(&self.key, &dirty)
                    .map_err(query_error)?;
            }
            editor.retain(|name| dirty.contains_key(name));
            cache.editor.extend(editor);
            cache.dirty.extend(dirty);
            cache.mapper_sources = Some(Arc::new(files));
            if cache.inventory.is_some() {
                cache.manifest_has_java_source = true;
            } else {
                cache.pending.extend(accepted);
            }
        }
        cache.mapper_incomplete |= incomplete;
        cache.deferred_mappers = retry;
        Ok(())
    }
}

pub(super) fn hover(
    cache: &Cache,
    worker: &Workspace,
    name: &str,
    input: &Value,
    cancel: &Cancellation,
    epoch: u64,
    root: &Path,
) -> Result<Value> {
    if !mapper_path(name) || cache.mapper_sources.is_none()
        || (cache.dirty.contains_key(name) && !cache.editor.contains(name))
    {
        return Err(STALE.into());
    }
    let position: Position = serde_json::from_value(input["position"].clone()).map_err(|_| STALE)?;
    let path = display_path(&root.join(name));
    let mut items = Vec::new();
    let complete = worker
        .visit_mapper_items(name, Some(string(input, "source")?), Some(position), cancel, |item| {
            if item.kind == "class" && item.detail.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                items.push(json!({
                    "path":path,"name":item.name,"kind":item.kind,"epoch":epoch,
                    "range":item.range,"line":item.range.start.line+1,"summary":item.detail,
                    "exact":item.confidence == hyper_lsp_core::Confidence::Exact
                }));
            }
        })
        .map_err(query_error)?
        && !cache.partial && !cache.mapper_incomplete && cache.deferred_mappers.is_empty()
        && !cache.dirty.keys().any(|p| input_language(p) == Some(Language::Java) && !cache.editor.contains(p));
    Ok(json!({"epoch":epoch,"items":items,"complete":complete}))
}

pub(super) fn origins(
    cache: &Cache,
    worker: &Workspace,
    name: &str,
    input: &Value,
    cancel: &Cancellation,
    epoch: u64,
    root: &Path,
) -> Result<Value> {
    if input.get("epoch").is_some() && input["epoch"].as_u64() != Some(epoch) {
        return Err(STALE.into());
    }
    let visible: hyper_lsp_core::Range =
        serde_json::from_value(input["visible"].clone()).map_err(|_| STALE)?;
    let start = (visible.start.line, visible.start.character);
    let end = (visible.end.line, visible.end.character);
    if end < start {
        return Err(STALE.into());
    }
    let is_xml = mapper_path(name);
    let kind = if is_xml { "statement" } else { "method" };
    let mut candidates = Vec::new();
    let mut complete =
        !cache.mapper_incomplete && cache.deferred_mappers.is_empty() && !cache.partial;
    if let Some(resources) = &cache.mapper_sources {
        complete &= worker
            .visit_mapper_symbols(name, Some(string(input, "source")?), cancel, |item| {
                let at = (item.range.start.line, item.range.start.character);
                if item.kind == kind
                    && at >= start
                    && at < end
                    && item.detail.as_deref().is_some_and(|s| !s.trim().is_empty())
                {
                    candidates.push((item, is_xml));
                }
            })
            .map_err(query_error)?;
        if !is_xml {
            for path in resources.names() {
                if candidates.iter().all(|(_, matched)| *matched) {
                    break;
                }
                if cache.dirty.contains_key(path) && !cache.editor.contains(path) {
                    complete = false;
                    continue;
                }
                complete &= worker
                    .visit_mapper_symbols(path, None, cancel, |item| {
                        if item.kind == "statement" {
                            for (method, matched) in &mut candidates {
                                if item.detail == method.detail && item.name == method.name {
                                    *matched = true;
                                }
                            }
                        }
                    })
                    .map_err(query_error)?;
            }
        }
    }
    let path = display_path(&root.join(name));
    let items: Vec<_> = candidates
        .into_iter()
        .filter(|(_, matched)| *matched)
        .map(|(item, _)| {
            json!({
                "name":item.name,"kind":kind,"range":item.range,"path":path,
                "epoch":epoch,"line":item.range.start.line+1
            })
        })
        .collect();
    let reason = (!complete).then_some("Mapper 声明覆盖不完整，点击后重新查找定义");
    Ok(
        json!({"items":items,"epoch":epoch,"view":input["view"],"complete":complete,"reason":reason}),
    )
}
