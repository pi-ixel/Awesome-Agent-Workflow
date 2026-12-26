use hyper_lsp_core::*;

/// Skip only shadowed pages, preserving partial coverage even across page boundaries.
pub fn symbol_batch(
    host: &MemoryHost,
    mut request: Request,
    cancel: &Cancellation,
) -> Result<Page> {
    let mut partial = None;
    for _ in 0..32 {
        let mut page = host.workspace_symbols(&request, cancel)?;
        if !page.complete && page.status == Status::Partial {
            partial = page.reason.clone();
        }
        if !page.items.is_empty() || page.next_cursor.is_none() {
            if partial.is_some() {
                page.complete = false;
                page.status = Status::Partial;
                page.reason = partial;
            }
            return Ok(page);
        }
        if page.next_cursor == request.cursor {
            return Err(Error::Invalid);
        }
        request.cursor = page.next_cursor;
    }
    Err(Error::Unavailable)
}
