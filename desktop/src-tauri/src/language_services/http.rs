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
        Ok(self
            .route_facts(cancel, &Filter { method: None, path }, usize::MAX)?
            .0)
    }
    pub fn route_facts(
        &self,
        cancel: &Cancellation,
        filter: &Filter<'_>,
        limit: usize,
    ) -> Result<(Vec<Route>, Option<String>)> {
        if !self.valid || self.session.is_empty() {
            return Err(Error::Stale);
        }
        let mut r: Request = serde_json::from_value(json!({
            "contract":"H1","workspaceId":self.id,"revision":self.handle.revision(),
            "sessionId":self.session,"operation":"routes","query":filter.path,
            "limit":200,"requestId":nonce().to_string()
        }))
        .map_err(|_| Error::Invalid)?;
        let mut facts = vec![];
        let mut reason = None;
        let source = self.routes.as_ref().ok_or(Error::Unavailable)?;
        let mut cursors = std::collections::HashSet::new();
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
                self.resolve_path(&f.uri)?;
                self.handle.read(&self.session, &f.uri)?;
                if filter.accepts(&f) {
                    if facts.len() == limit {
                        return Ok((facts, Some("limit".into())));
                    }
                    facts.push(f);
                }
            }
            let Some(cursor) = next else { break };
            if !cursors.insert(cursor.clone()) {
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
        Ok((facts, reason))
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
type Value = serde_json::Value;
const PAGE: usize = 150;
pub struct Window {
    key: String,
    epoch: u64,
    ticket: u64,
    offset: usize,
    complete: bool,
    pub reason: Option<String>,
    items: Vec<Value>,
}
impl Window {
    pub fn new(
        query: &str,
        epoch: u64,
        ticket: u64,
        complete: bool,
        mut facts: Vec<(String, Route)>,
    ) -> Self {
        // 先按声明和精确性排序。保留相同落点的不同方法与路径。
        facts.sort_by_cached_key(|(file, r)| {
            (
                json!(r.direction) != "definition",
                !precise(r, r),
                r.path.clone(),
                r.method.clone(),
                file.clone(),
                r.range.start.line,
                r.range.start.character,
                r.range.end.line,
                r.range.end.character,
            )
        });
        facts.dedup_by(|(p, a), (q, b)| {
            p == q
                && a.method == b.method
                && a.path == b.path
                && a.range == b.range
                && a.direction == b.direction
        });
        let reason = (facts.len() > 600).then(|| "limit".to_owned());
        let complete = complete && reason.is_none();
        let items=facts.into_iter().take(600).map(|(file,r)|json!({"path":file,"name":format!("{} {}",r.method,r.path),"kind":"HTTP","epoch":epoch,"range":r.range,"line":r.range.start.line+1,"route":{"direction":r.direction,"uncertain":!precise(&r,&r)}})).collect();
        Self {
            key: query.to_owned(),
            epoch,
            ticket,
            reason,
            offset: 0,
            complete,
            items,
        }
    }
    pub fn page(&self) -> Value {
        json!({"routeReason":self.reason,"ticket":self.ticket,"epoch":self.epoch,"offset":self.offset,"total":self.items.len(),"complete":self.complete,"items":&self.items[self.offset..self.items.len().min(self.offset+PAGE)]})
    }
    pub fn turn(&mut self, query: &str, epoch: u64, ticket: u64, to: u64) -> Option<Value> {
        let to = usize::try_from(to).ok()?;
        if self.key != query
            || self.epoch != epoch
            || self.ticket != ticket
            || to >= self.items.len()
            || self.offset.abs_diff(to) != PAGE
        {
            return None;
        }
        self.offset = to;
        Some(self.page())
    }
}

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
        let mut hits: Vec<_> = others
            .iter()
            .filter(|b| {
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
            })
            .collect();
        hits.sort_by_key(|b| (!precise(a, b), a.path != b.path, a.method != b.method));
        Ok(hits)
    }
}
