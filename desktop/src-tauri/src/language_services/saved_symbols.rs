//! Consume authenticated provider pages, retaining only the requested UI window.
use super::*;

pub(super) enum Source {
    H1,
    Rust(hyper_rust_lsp::core::symbols::Catalog),
}

impl Workspace {
    pub(crate) fn saved_symbols(
        &self,
        query: &str,
        token: &Cancellation,
        mut emit: impl FnMut(&Item) -> Result<()>,
    ) -> Result<bool> {
        if !self.valid || token.cancelled() { return Err(Error::Stale); }
        match self.symbol_source.as_ref().ok_or(Error::Unavailable)? {
            Source::Rust(catalog) => {
                let result = catalog.stream(query, 150, token, |items, _| {
                    for item in items { emit(item)?; }
                    Ok(())
                })?;
                Ok(!result.partial)
            }
            Source::H1 => {
                let mut request = Request {
                    contract: "H1".into(),
                    request_id: nonce().to_string(),
                    workspace_id: self.id.clone(),
                    session_id: self.session.clone(),
                    revision: self.handle.revision(),
                    operation: Operation::WorkspaceSymbol,
                    document: None, position: None, query: Some(query.into()),
                    include_declaration: None, limit: Some(150), cursor: None,
                };
                let mut complete = true;
                let mut checkpoint = None;
                let mut pages = 0usize;
                loop {
                    if token.cancelled() { return Err(Error::Cancelled); }
                    let page = collect(self.provider.as_ref(), &self.handle, &request, token);
                    check_page_status(page.status)?;
                    if self.handle.revision() != request.revision { return Err(Error::Stale); }
                    complete &= page.status == Status::Ok;
                    for item in &page.items { emit(item)?; }
                    let Some(next) = page.next_cursor else { return Ok(complete && page.complete); };
                    if next.is_empty() || Some(&next) == request.cursor.as_ref()
                        || Some(&next) == checkpoint.as_ref() { return Err(Error::Invalid); }
                    pages += 1;
                    if pages.is_power_of_two() { checkpoint = Some(next.clone()); }
                    request.cursor = Some(next);
                }
            }
        }
    }
}
