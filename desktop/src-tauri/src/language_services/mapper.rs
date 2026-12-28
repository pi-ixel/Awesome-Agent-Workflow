use super::*;

// H1 is the sole source of method/statement ownership. Walk each page once,
// retaining only declarations in the caller's viewport.
impl Workspace {
    pub(crate) fn visit_mapper_symbols(
        &self,
        name: &str,
        rendered: Option<&str>,
        cancel: &Cancellation,
        visit: impl FnMut(Item),
    ) -> Result<bool> {
        self.visit_mapper_items(name, rendered, None, cancel, visit)
    }

    // Read-only H1 inspection. A hover never starts a navigation or replaces
    // a user's active definition/references continuation.
    pub(crate) fn visit_mapper_items(
        &self,
        name: &str,
        rendered: Option<&str>,
        position: Option<Position>,
        cancel: &Cancellation,
        mut visit: impl FnMut(Item),
    ) -> Result<bool> {
        if self.language != Language::Java || !self.valid || self.session.is_empty() {
            return Err(Error::Denied);
        }
        let uri = source_uri(self.language, &self.root, name)?;
        let snapshot = self.handle.read(&self.session, &uri)?;
        if rendered.is_some_and(|text| text != snapshot.text.as_ref()) {
            return Err(Error::Stale);
        }
        let mut request = Request {
            contract: "H1".into(),
            request_id: nonce().to_string(),
            workspace_id: self.id.clone(),
            session_id: self.session.clone(),
            revision: snapshot.revision,
            operation: if position.is_some() {
                Operation::Hover
            } else {
                Operation::DocumentSymbol
            },
            document: Some(Document {
                uri: uri.clone(),
                version: snapshot.version,
            }),
            position,
            query: None,
            include_declaration: None,
            limit: Some(200),
            cursor: None,
        };
        drop(snapshot);
        let mut complete = true;
        let mut checkpoint = None;
        let mut step = 0usize;
        loop {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            let page = collect(self.provider.as_ref(), &self.handle, &request, cancel);
            check_page_status(page.status)?;
            if self.handle.revision() != request.revision {
                return Err(Error::Stale);
            }
            complete &= page.status == Status::Ok && page.complete;
            let empty = page.items.is_empty();
            for item in page.items {
                if item.uri != uri {
                    return Err(Error::Denied);
                }
                visit(item);
            }
            let Some(cursor) = page.next_cursor else {
                return Ok(complete);
            };
            if empty
                || cursor.is_empty()
                || Some(&cursor) == request.cursor.as_ref()
                || Some(&cursor) == checkpoint.as_ref()
            {
                return Err(Error::Invalid);
            }
            step += 1;
            if step.is_power_of_two() {
                checkpoint = Some(cursor.clone());
            }
            request.cursor = Some(cursor);
        }
    }
}
