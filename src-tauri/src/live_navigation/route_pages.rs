//! Re-authorize the complete stream on every turn. Keep only the query binding,
//! group sizes and stream digest between calls, never source text or result rows.
use super::*;
use crate::language_services::http;
use hyper_lsp_core::Error;
use sha2::{Digest, Sha256};

pub(super) struct Window {
    meta: http::Window,
    input: Value,
    source: Option<[u8; 32]>,
    digest: [u8; 32],
}
pub(super) struct Replay {
    page: http::RoutePage,
    digest: [u8; 32],
}
fn at<'a>(scope: &Scope, cache: &'a Cache, root: &Path) -> Result<&'a Cache> {
    if root == scope.root {
        Ok(cache)
    } else {
        cache.related.get(root).ok_or_else(|| STALE.into())
    }
}
pub(super) fn resume(
    scope: &Scope,
    input: &mut Value,
    cache: &Cache,
    epoch: u64,
    seq: u64,
) -> Result<Option<Replay>> {
    if input["op"] != "routePage" {
        return Ok(None);
    }
    if cache.epoch != epoch
        || input["epoch"].as_u64() != Some(epoch)
        || input["ticket"].as_u64() != Some(seq)
    {
        return Err(STALE.into());
    }
    let window = cache.last_routes.as_ref().ok_or(STALE)?;
    let page = window
        .meta
        .turn(
            input["query"].as_str().ok_or(STALE)?.trim(),
            epoch,
            seq,
            input["offset"].as_u64().ok_or(STALE)?,
        )
        .ok_or(STALE)?;
    *input = window.input.clone();
    if let Some(expected) = window.source {
        let (root, name) = scope.locate(Path::new(string(input, "path")?))?;
        let source = at(scope, cache, root)?.read(&name)?;
        if Sha256::digest(source.as_bytes())[..] != expected {
            return Err(STALE.into());
        }
        input["source"] = json!(source.as_ref());
    }
    Ok(Some(Replay {
        page,
        digest: window.digest,
    }))
}
fn readable(cache: &Cache, name: &str) -> bool {
    cache.editor.contains(name) || (!cache.dirty.contains_key(name) && cache.saved(name))
}
#[allow(clippy::too_many_arguments)]
pub(super) fn scan(
    scope: &Scope,
    cache: &mut Cache,
    input: &Value,
    marker: Option<&str>,
    replay: Option<Replay>,
    epoch: u64,
    seq: u64,
    mut complete: bool,
) -> Result<Value> {
    let cancel = Cancellation::default();
    {
        let mut slot = scope.token.lock().map_err(|_| STALE)?;
        if scope.request.load(Ordering::Acquire) != seq {
            return Err(STALE.into());
        }
        *slot = Some(cancel.clone());
    }
    let mut view = http::RouteView::default();
    let mut anchors = Vec::new();
    let mut reason = None;
    let catalog = input["op"] == "routeSearch";
    let (binding, source, origin, query) = if catalog {
        let q = input["query"].as_str().ok_or(STALE)?.trim();
        (
            json!({"op":"routeSearch","query":q,"markerPath":input["markerPath"].as_str()}),
            None,
            None,
            q,
        )
    } else {
        let file = string(input, "path")?;
        let (root, name) = scope.locate(Path::new(file))?;
        let src = at(scope, cache, root)?;
        let lang = language(&name).ok_or(STALE)?;
        if !readable(src, &name) {
            return Err(STALE.into());
        }
        let pos: Position = serde_json::from_value(input["position"].clone()).map_err(|_| STALE)?;
        let (_, worker) = src.workers.iter().find(|(l, _)| *l == lang).ok_or(STALE)?;
        view.register(worker).map_err(|_| STALE)?;
        reason = worker
            .visit_routes(&cancel, &http::Filter::parse(""), |path, r| {
                if path == name && r.range.start.line <= pos.line && pos.line <= r.range.end.line {
                    anchors.push(r)
                }
                Ok(())
            })
            .map_err(|_| STALE)?;
        if anchors.is_empty() {
            return Err(STALE.into());
        }
        (
            json!({"op":"routes","path":file,"position":pos}),
            Some(Sha256::digest(input["source"].as_str().ok_or(STALE)?.as_bytes()).into()),
            Some(lang),
            "",
        )
    };
    let filter = http::Filter::parse(query);
    let (mut page, previous) = match replay {
        Some(old) => (old.page, Some(old.digest)),
        None => (http::RoutePage::new(query, epoch, seq), None),
    };
    let mut hash = Sha256::new();
    for root in scope.roots().take(if catalog { 1 } else { usize::MAX }) {
        let c = at(scope, cache, root)?;
        if c.partial
            || c.dirty.keys().any(|n| {
                !c.editor.contains(n) && matches!(language(n), Some(Language::Java | Language::Web))
            })
        {
            complete = false
        }
        for lang in [Language::Java, Language::Web] {
            if origin == Some(lang) || marker.is_some_and(|p| language(p) != Some(lang)) {
                continue;
            }
            if !settings::enabled(lang) {
                complete = false;
                continue;
            }
            if !c.has_language(lang) {
                continue;
            }
            scope.check(seq, epoch)?;
            let (_, w) = c.workers.iter().find(|(l, _)| *l == lang).ok_or(STALE)?;
            view.register(w).map_err(|_| STALE)?;
            let mut last = None;
            let result = w.visit_routes(&cancel, &filter, |name, r| {
                if marker.is_some_and(|p| p != name) {
                    return Ok(());
                }
                if !readable(c, name) {
                    complete = false;
                    return Ok(());
                }
                let mut matched = None;
                if !catalog {
                    for a in &anchors {
                        if view.accepts(a, &r)? {
                            matched = Some(http::precise(a, &r));
                            if matched == Some(true) {
                                break;
                            }
                        }
                    }
                    if matched.is_none() {
                        return Ok(());
                    }
                }
                let file = display_path(&root.join(name));
                let row = Sha256::digest(
                    serde_json::to_vec(&(&file, &r, matched)).map_err(|_| Error::Invalid)?,
                );
                if last.as_ref() == Some(&row) {
                    return Ok(());
                }
                hash.update(row);
                last = Some(row);
                page.push(&file, &r, matched);
                Ok(())
            });
            let partial = match result {
                Ok(p) => p,
                Err(Error::Unavailable | Error::BudgetExceeded) => Some("partial".into()),
                Err(_) => return Err(STALE.into()),
            };
            reason = reason.or(partial);
        }
    }
    let digest: [u8; 32] = hash.finalize().into();
    if previous.is_some_and(|old| old != digest) {
        return Err(STALE.into());
    }
    let (meta, value) = page.finish(complete, reason).ok_or(STALE)?;
    scope.verify()?;
    scope.check(seq, epoch)?;
    cache.last_routes = Some(Window {
        meta,
        input: binding,
        source,
        digest,
    });
    Ok(value)
}
