use super::*;
use serde_json::json;
pub(super) enum Source {
    Java(Arc<JavaProvider>),
    Web(Arc<hyper_web_lsp::WebProvider>),
}
impl Workspace {
    pub fn routes(&self, cancel: &Cancellation) -> Result<Vec<Route>> {
        self.routes_matching(cancel, "")
    }
    pub fn routes_matching(&self, cancel: &Cancellation, path: &str) -> Result<Vec<Route>> {
        let mut facts = vec![];
        self.visit_routes(cancel, &Filter { method: None, path }, |_, fact| {
            facts.push(fact);
            Ok(())
        })?;
        Ok(facts)
    }

    /// Consume the complete authorized stream. A filtered provider page can be empty.
    pub fn visit_routes(
        &self,
        cancel: &Cancellation,
        filter: &Filter<'_>,
        mut visit: impl FnMut(&str, Route) -> Result<()>,
    ) -> Result<Option<String>> {
        if !self.valid || self.session.is_empty() {
            return Err(Error::Stale);
        }
        let mut r: Request = serde_json::from_value(json!({
            "contract":"H1","workspaceId":self.id,"revision":self.handle.revision(),
            "sessionId":self.session,"operation":"routes","query":filter.path,
            "limit":200,"requestId":nonce().to_string()
        }))
        .map_err(|_| Error::Invalid)?;
        let mut reason = None;
        let source = self.routes.as_ref().ok_or(Error::Unavailable)?;
        let mut cursors = CursorGuard::default();
        let mut previous = None::<(String, String)>;
        loop {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            let (items, next) = match source {
                Source::Java(p) => (p.routes(&self.handle, &r, cancel)?, None),
                Source::Web(p) => {
                    let page = p
                        .routes_page(&self.handle, &r, cancel)
                        .map_err(|s| match s {
                            Status::Cancelled => Error::Cancelled,
                            Status::Stale => Error::Stale,
                            _ => Error::Unavailable,
                        })?;
                    if page.contract != r.contract
                        || page.request_id != r.request_id
                        || page.session_id != r.session_id
                        || page.workspace_id != r.workspace_id
                        || page.revision != r.revision
                    {
                        return Err(Error::Stale);
                    }
                    if !page.complete || page.status == Status::Partial {
                        reason
                            .get_or_insert_with(|| page.reason.unwrap_or_else(|| "partial".into()));
                    }
                    (page.items, page.next_cursor)
                }
            };
            // 先消费本页。过滤后为空也可能仍有下一页。
            for f in items {
                if cancel.cancelled() {
                    return Err(Error::Cancelled);
                }
                if f.workspace_id != r.workspace_id || f.revision != r.revision {
                    return Err(Error::Stale);
                }
                if previous.as_ref().is_none_or(|(uri, _)| uri != &f.uri) {
                    let path = self.resolve_path(&f.uri)?;
                    let snapshot = self.handle.read(&self.session, &f.uri)?;
                    if snapshot.revision != r.revision {
                        return Err(Error::Stale);
                    }
                    previous = Some((f.uri.clone(), path));
                }
                if filter.accepts(&f) {
                    visit(&previous.as_ref().ok_or(Error::Stale)?.1, f)?;
                }
            }
            let Some(cursor) = next else { break };
            if !cursors.advance(&cursor) {
                return Err(Error::Invalid);
            }
            r.cursor = Some(cursor);
            r.request_id = nonce().to_string();
        }
        if cancel.cancelled() {
            return Err(Error::Cancelled);
        }
        if self.handle.revision() != r.revision {
            return Err(Error::Stale);
        }
        Ok(reason)
    }
}
pub fn precise(a: &Route, b: &Route) -> bool {
    a.confidence == Confidence::Exact
        && b.confidence == Confidence::Exact
        && a.method == b.method
        && a.method != "ANY"
        && a.path == b.path
        && !a.path.contains(['{', '*', ':', '$'])
}
pub fn matches<'a>(from: &Route, other: &'a [Route]) -> Vec<&'a Route> {
    let mut hits: Vec<_> = other.iter().filter(|r| from.compatible(r)).collect();
    hits.sort_by_key(|r| {
        (
            !precise(from, r),
            r.path != from.path,
            r.method != from.method,
        )
    });
    hits
}
pub struct Filter<'a> {
    method: Option<String>,
    pub path: &'a str,
}
impl<'a> Filter<'a> {
    pub fn parse(text: &'a str) -> Self {
        let (head, tail) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
        let verb = head.to_ascii_uppercase();
        if matches!(
            verb.as_str(),
            "GET"
                | "POST"
                | "DELETE"
                | "PATCH"
                | "PUT"
                | "HEAD"
                | "OPTIONS"
                | "TRACE"
                | "CONNECT"
                | "ANY"
        ) {
            Self {
                method: Some(verb),
                path: tail.trim(),
            }
        } else {
            Self {
                method: None,
                path: text,
            }
        }
    }
    pub fn accepts(&self, r: &Route) -> bool {
        self.method.as_ref().is_none_or(|m| m == &r.method) && r.path.contains(self.path)
    }
}
// Brent cycle detection retains one opaque cursor even on a long provider stream.
#[derive(Default)]
struct CursorGuard {
    anchor: Option<String>,
    period: usize,
    span: usize,
}
impl CursorGuard {
    fn advance(&mut self, cursor: &str) -> bool {
        if cursor.is_empty() || self.anchor.as_deref() == Some(cursor) {
            return false;
        }
        if self.span == self.period {
            self.anchor = Some(cursor.into());
            self.period = self.period.saturating_mul(2).max(1);
            self.span = 0;
        }
        self.span += 1;
        true
    }
}

mod pages;
pub use pages::{Page as RoutePage, Window};

// Each root has its own H1 identity. Cross-root comparison is only legal inside a
// single host request after verifying the primary and all associated roots.
// Keep original H1 identities intact and reject mixed revisions within a root.
#[derive(Default)]
pub struct RouteView(std::collections::HashMap<String, u64>);
impl RouteView {
    pub fn register(&mut self, w: &Workspace) -> Result<()> {
        let revision = w.handle.revision();
        if self
            .0
            .insert(w.id.clone(), revision)
            .is_some_and(|old| old != revision)
        {
            return Err(Error::Stale);
        }
        Ok(())
    }
    pub fn matches<'a>(&self, a: &Route, others: &'a [Route]) -> Result<Vec<&'a Route>> {
        if std::iter::once(a)
            .chain(others)
            .any(|r| self.0.get(&r.workspace_id) != Some(&r.revision))
        {
            return Err(Error::Stale);
        }
        let mut hits: Vec<_> = others.iter().filter(|b| compatible(a, b)).collect();
        hits.sort_by_key(|b| (!precise(a, b), a.path != b.path, a.method != b.method));
        Ok(hits)
    }
    pub fn accepts(&self, a: &Route, b: &Route) -> Result<bool> {
        if [a, b]
            .iter()
            .any(|r| self.0.get(&r.workspace_id) != Some(&r.revision))
        {
            return Err(Error::Stale);
        }
        Ok(compatible(a, b))
    }
}
fn compatible(a: &Route, b: &Route) -> bool {
    if a.workspace_id == b.workspace_id {
        return a.compatible(b);
    }
    if a.direction == b.direction
        || !(a.method == b.method || a.method == "ANY" || b.method == "ANY")
    {
        return false;
    }
    fn parts(path: &str) -> impl Iterator<Item = &str> {
        path.split(['?', '#']).next().unwrap_or_default().split('/')
    }
    let parameter = |s: &str| s.len() > 2 && s.starts_with('{') && s.ends_with('}');
    let mut rhs = parts(&b.path);
    parts(&a.path).all(|s| {
        rhs.next().is_some_and(|t| {
            s == t || (!s.is_empty() && !t.is_empty() && (parameter(s) || parameter(t)))
        })
    }) && rhs.next().is_none()
}
