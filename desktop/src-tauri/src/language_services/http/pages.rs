//! A cursor retains counts only. Each page is reconstructed from a freshly authorized
//! scan in provider order, partitioned by definition/call and confidence.
use super::{Direction, Route, json, precise};
use serde_json::Value;

const PAGE: usize = 150;
const GROUPS: usize = 4;
#[derive(Clone)]
pub struct Window {
    key: String,
    epoch: u64,
    ticket: u64,
    offset: usize,
    counts: [usize; GROUPS],
    complete: bool,
    reason: Option<String>,
}
pub struct Page {
    window: Window,
    previous: Option<[usize; GROUPS]>,
    items: [Vec<Value>; GROUPS],
}
impl Window {
    pub fn turn(&self, query: &str, epoch: u64, ticket: u64, to: u64) -> Option<Page> {
        let offset = usize::try_from(to).ok()?;
        if self.key != query
            || self.epoch != epoch
            || self.ticket != ticket
            || self.offset.abs_diff(offset) != PAGE
            || offset >= self.counts.iter().sum::<usize>()
        {
            return None;
        }
        Some(Page {
            window: Self {
                offset,
                counts: [0; GROUPS],
                ..self.clone()
            },
            previous: Some(self.counts),
            items: Default::default(),
        })
    }
}
impl Page {
    pub fn new(query: &str, epoch: u64, ticket: u64) -> Self {
        Self {
            window: Window {
                key: query.to_owned(),
                epoch,
                ticket,
                offset: 0,
                counts: [0; GROUPS],
                complete: false,
                reason: None,
            },
            previous: None,
            items: Default::default(),
        }
    }

    /// None is a catalog row, Some is a location ranked against the source mappings.
    pub fn push(&mut self, file: &str, r: &Route, matched: Option<bool>) {
        let exact = matched.unwrap_or_else(|| precise(r, r));
        let group = usize::from(!exact)
            + if matched.is_none() && r.direction != Direction::Definition {
                2
            } else {
                0
            };
        let prior = self
            .previous
            .map_or(0, |old| old[..group].iter().sum::<usize>());
        let ordinal = prior + self.window.counts[group];
        self.window.counts[group] += 1;
        if ordinal < self.window.offset || ordinal - self.window.offset >= PAGE {
            return;
        }
        let epoch = self.window.epoch;
        let name = format!("{} {}", r.method, r.path);
        let row = if matched.is_some() {
            json!({"path":file,"name":format!("{name} · {}",if exact{"静态"}else{"候选"}),
                "kind":"HTTP","epoch":epoch,"range":r.range,"line":r.range.start.line+1,"exact":exact,"dirty":false})
        } else {
            json!({"path":file,"name":name,"kind":"HTTP","epoch":epoch,
                "range":r.range,"line":r.range.start.line+1,
                "route":{"direction":r.direction,"uncertain":!exact}})
        };
        self.items[group].push(row);
        {
            let mut free = PAGE;
            for items in &mut self.items {
                items.truncate(free);
                free -= items.len();
            }
        }
    }
    pub fn finish(mut self, complete: bool, reason: Option<String>) -> Option<(Window, Value)> {
        let w = &mut self.window;
        let complete = complete && reason.is_none();
        if self.previous.is_some_and(|counts| {
            counts != w.counts || w.complete != complete || w.reason != reason
        }) {
            return None;
        }
        w.complete = complete;
        w.reason = reason;
        let total = w.counts.iter().sum::<usize>();
        let rows = self.items.into_iter().flatten().collect::<Vec<_>>();
        if rows.len() != total.checked_sub(w.offset)?.min(PAGE) {
            return None;
        }
        let page = json!({"routeReason":w.reason,"ticket":w.ticket,"epoch":w.epoch,
            "offset":w.offset,"total":total,"complete":complete,"items":rows});
        Some((self.window, page))
    }
}
