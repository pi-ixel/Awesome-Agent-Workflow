use super::*;
use hyper_lsp_core::hosted::{Hosted, RelationKind};
use serde_json::{Value, json};

pub struct Outline {
    pub items: Vec<Value>,
    pub reason: Option<String>,
}
impl Workspace {
    pub fn outline(
        &self,
        path: &str,
        source: &str,
        visible: Option<Range>,
        generation: &(dyn Fn() -> u64 + Sync),
        cancel: &Cancellation,
    ) -> Result<Option<Outline>> {
        if !self.valid || self.session.is_empty() {
            return Err(Error::Stale);
        }
        let uri = uri(self.language, &self.root, path)?;
        let snapshot = self.handle.read(&self.session, &uri)?;
        if snapshot.text.as_ref() != source {
            return Err(Error::Stale);
        }
        let view = Hosted::new(
            &self.handle,
            &self.session,
            generation,
            Some(self.extension.as_ref()),
        );
        let mut q = view.query(
            nonce().to_string(),
            Document {
                uri,
                version: snapshot.version,
            },
            visible,
            150,
        );
        let mut out = Outline {
            items: vec![],
            reason: None,
        };
        for _ in 0..4 {
            macro_rules! consume {
                ($page:expr,$entry:ident,$value:expr) => {{
                    let page = $page;
                    if !view.is_current(page.query(), cancel) {
                        return Err(Error::Stale);
                    }
                    match page.status {
                        Status::Unsupported if out.items.is_empty() => return Ok(None),
                        Status::Ok | Status::Partial => {}
                        _ => return Err(Error::Unavailable),
                    }
                    let next = page.next_query(nonce().to_string());
                    if !page.complete {
                        out.reason = page.reason.or_else(|| Some("partial".into()));
                    }
                    for $entry in page.items {
                        if cancel.cancelled() {
                            return Err(Error::Cancelled);
                        }
                        out.items.push($value);
                    }
                    next
                }};
            }
            let next = if visible.is_none() {
                consume!(
                    view.structure(&q, cancel),
                    d,
                    json!({"symbolId":d.symbol_id,"parentId":d.parent_id,"name":d.name,"kind":d.kind,"range":d.selection,"body":d.range,"line":d.selection.start.line+1,"signature":d.signature,"parameters":d.parameter_types,"returns":d.return_type})
                )
            } else {
                consume!(view.relations(&q, cancel), r, {
                    let target = self.resolve_path(&r.target.document.uri)?;
                    let text = self.handle.read(&self.session, &r.target.document.uri)?;
                    if text.version != r.target.document.version {
                        return Err(Error::Stale);
                    }
                    let range = r.target.selection;
                    let a = hyper_lsp_core::byte_offset(&text.text, range.start)
                        .map_err(|_| Error::Invalid)?;
                    let b = hyper_lsp_core::byte_offset(&text.text, range.end)
                        .map_err(|_| Error::Invalid)?;
                    let name = text
                        .text
                        .get(a..b)
                        .filter(|s| !s.is_empty() && s.len() <= 1024)
                        .ok_or(Error::Invalid)?;
                    let down = matches!(
                        r.kind,
                        RelationKind::ImplementedBy | RelationKind::OverriddenBy
                    );
                    json!({"relative":target,"name":name,"kind":format!("{:?}",r.kind),"range":range,"line":range.start.line+1,"origin":r.source.selection,"symbolId":r.source.symbol_id,"targetId":r.target.symbol_id,"down":down,"exact":r.confidence==Confidence::Exact})
                })
            };
            if !view.is_current(&q, cancel) {
                return Err(Error::Stale);
            }
            match next {
                Some(n) => q = n,
                None => return Ok(Some(out)),
            }
        }
        out.reason = Some("limit".into());
        Ok(Some(out))
    }
}
