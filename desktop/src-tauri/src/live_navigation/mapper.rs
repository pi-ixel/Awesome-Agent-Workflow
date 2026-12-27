//! Admit only catalogued Mapper resources recognized by the pinned Java H1 provider.
use super::*;

pub(super) fn navigation_language(name: &str) -> Option<Language> {
    if mapper_path(name) {
        settings::enabled(Language::Java).then_some(Language::Java)
    } else {
        language(name)
    }
}

impl Scope {
    pub(super) fn mapper_inputs(
        &self,
        root: &Path,
        pending: &mut Vec<String>,
        dirty: &mut Files,
        lane: QueryLane<'_>,
        epoch: u64,
        streamed: bool,
    ) -> Result<Option<Inventory>> {
        let resources: Vec<_> = pending.iter().filter(|n| mapper_path(n)).cloned().collect();
        if !streamed && resources.is_empty() {
            return Ok(None);
        }
        let mut files = Inventory::capture(
            root,
            if streamed { pending.as_slice() } else { &resources },
            input_language,
            self.epoch.clone(),
            epoch,
            self.reads.clone(),
            || self.check_lane(lane, epoch).is_ok(),
        )
        .map_err(|e| format!("无法核实工作区清单：{e:?}"))?;
        if resources.is_empty() {
            return Ok(Some(files));
        }
        let budget = BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000)));
        let mut rejected = std::collections::BTreeSet::new();
        for name in resources {
            self.check_lane(lane, epoch)?;
            let text = match dirty.get(&name) {
                Some(draft) => draft.clone(),
                None => files.read_source(Language::Java, &name).map_err(query_error)?,
            };
            let mut probe = Workspace::attach(
                root,
                &self.key,
                Files::from([(name.clone(), text.clone())]),
                budget,
            )
            .map_err(query_error)?;
            let pending_query = probe
                .navigate(
                    &name,
                    Position { line: 0, character: 0 },
                    &text,
                    Operation::DocumentSymbol,
                )
                .map_err(query_error)?;
            if matches!(lane, QueryLane::Navigation(_)) {
                *self.token.lock().map_err(|_| STALE)? = Some(pending_query.cancellation());
            }
            self.check_lane(lane, epoch)?;
            let answer = pending_query.resolve();
            self.check_lane(lane, epoch)?;
            if answer.status() != hyper_lsp_core::Status::Ok {
                return Err("无法确认 Mapper 文件，查询未完成".into());
            }
            let (symbols, complete) = probe.candidates(answer).map_err(query_error)?;
            if symbols.is_empty() {
                if !complete {
                    return Err("Mapper 符号查询不完整".into());
                }
                files.exclude(Language::Java, &name).map_err(query_error)?;
                dirty.remove(&name);
                rejected.insert(name);
            }
        }
        pending.retain(|n| !rejected.contains(n));
        self.verify()?;
        Ok(Some(files))
    }
}
