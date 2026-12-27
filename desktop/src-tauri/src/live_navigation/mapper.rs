//! Admit only catalogued Mapper resources recognized by the pinned Java H1 provider.
use super::*;

pub(super) fn navigation_language(name: &str) -> Option<Language> {
    if mapper_path(name) {
        settings::enabled(Language::Java).then_some(Language::Java)
    } else {
        language(name)
    }
}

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
    if lang == Language::Java && let Some(extra) = resources {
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
        let mut files = Inventory::capture(
            root,
            &cache.deferred_mappers,
            input_language,
            self.epoch.clone(),
            epoch,
            self.reads.clone(),
            || self.check_lane(lane, epoch).is_ok(),
        )
        .map_err(query_error)?;
        let budget = BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000)));
        let mut incomplete = false;
        let mut accepted = Vec::new();
        for name in cache.deferred_mappers.iter().cloned() {
            self.check_lane(lane, epoch)?;
            let result = self.recognize(
                &files, &name, dirty.get(&name), budget, lane, epoch,
            );
            self.check_lane(lane, epoch)?;
            let recognized = match result {
                Ok(value) => value,
                Err(hyper_lsp_core::Error::Invalid | hyper_lsp_core::Error::BudgetExceeded) => {
                    incomplete = true;
                    false
                }
                Err(error) => return Err(query_error(error)),
            };
            if !recognized {
                files.exclude(Language::Java, &name).map_err(query_error)?;
                dirty.remove(&name);
            } else {
                accepted.push(name);
            }
        }
        self.verify()?;
        self.check_lane(lane, epoch)?;
        if !accepted.is_empty() {
            if let Some((domain, _)) = &cache.domain {
                domain.edit_mappers(&self.key, &dirty).map_err(query_error)?;
            }
            editor.retain(|name| dirty.contains_key(name));
            cache.editor.extend(editor);
            cache.dirty.extend(dirty);
            cache.mapper_sources = Some(Arc::new(files));
            if cache.inventory.is_some() {
                cache.manifest_has_java_source = true;
                cache.workers.retain(|(lang, _)| *lang != Language::Java);
            } else {
                cache.pending.extend(accepted);
            }
        }
        cache.mapper_incomplete = incomplete;
        cache.deferred_mappers.clear();
        Ok(())
    }

    fn recognize(
        &self,
        files: &Inventory,
        name: &str,
        draft: Option<&Arc<str>>,
        budget: &Budget,
        lane: QueryLane<'_>,
        epoch: u64,
    ) -> hyper_lsp_core::Result<bool> {
        use hyper_lsp_core::{Error, Status};
        // read_source builds a Vec before handing the bytes to Arc<str>.
        // Account for both allocations before admitting an untrusted resource.
        let bytes = files.source_bytes(Language::Java, name)?;
        let _lease = budget.reserve(bytes.checked_mul(2).ok_or(Error::BudgetExceeded)?)?;
        let disk = files.read_source(Language::Java, name)?;
        let text = draft.unwrap_or(&disk);
        let mut probe = Workspace::attach(
            &self.root,
            &self.key,
            Files::from([(name.to_owned(), text.clone())]),
            budget,
        )?;
        let pending = probe.navigate(
            name,
            Position { line: 0, character: 0 },
            text,
            Operation::DocumentSymbol,
        )?;
        if matches!(lane, QueryLane::Navigation(_)) {
            *self.token.lock().map_err(|_| Error::Stale)? = Some(pending.cancellation());
        }
        self.check_lane(lane, epoch).map_err(|_| Error::Cancelled)?;
        let answer = pending.resolve();
        // Multiple XML declarations can be Partial. They are evidence of an
        // input only, never proof of a unique destination.
        match answer.status() {
            Status::Ok | Status::Partial => {}
            Status::BudgetExceeded => return Err(Error::BudgetExceeded),
            Status::Cancelled => return Err(Error::Cancelled),
            _ => return Err(Error::Stale),
        }
        let (symbols, complete) = probe.candidates(answer)?;
        if symbols.is_empty() && !complete {
            return Err(Error::Invalid);
        }
        Ok(symbols.iter().any(|(_, item)| {
            item.detail.as_deref().is_some_and(|owner| !owner.trim().is_empty())
        }))
    }
}
