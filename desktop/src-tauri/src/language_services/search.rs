use hyper_lsp_core::*;

/// Skip only shadowed pages, preserving partial coverage even across page boundaries.
pub fn symbol_batch(
    host: &MemoryHost,
    mut request: Request,
    cancel: &Cancellation,
) -> Result<Page> {
    let mut partial = None;
    const WINDOW: usize = 32;
    for visited in 1..=WINDOW {
        let mut page = host.workspace_symbols(&request, cancel)?;
        if !page.complete && page.status == Status::Partial {
            partial = page.reason.clone();
        }
        if let Some(next) = &page.next_cursor {
            if next.is_empty() || Some(next) == request.cursor.as_ref() {
                return Err(Error::Invalid);
            }
        }
        // A full window of shadowed facts is progress, not a terminal miss.
        if visited == WINDOW || !page.items.is_empty() || page.next_cursor.is_none() {
            if partial.is_some() {
                page.complete = false;
                page.status = Status::Partial;
                page.reason = partial;
            }
            return Ok(page);
        }
        request.cursor = page.next_cursor;
    }
    unreachable!("nonempty window returns its last page")
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper_lsp_core::index::Index;

    #[test]
    fn masked_window_retains_the_next_cursor_for_hit_33() {
        let dir = tempfile::tempdir().unwrap();
        let a = "file:///fixture/A.java".to_owned();
        let b = "file:///fixture/B.java".to_owned();
        let host = MemoryHost::indexed(
            "file:///fixture/",
            65536,
            [(a.clone(), "run".into()), (b.clone(), "runLater".into())].into(),
            Index::open(dir.path(), "W1").unwrap(),
        ).unwrap();
        let replacement = |uri: &String, range: std::ops::Range<usize>| Replacement {
            uri: uri.clone(),
            facts: range.map(|i| {
                let name = format!("run{i:02}");
                let mut item = conformance::fixture_host().0.targets.remove(0);
                item.name = name.clone();
                item.uri = uri.clone();
                item.symbol_id = Some(format!("W1:m:{name}"));
                Fact::Symbol {
                    item,
                    module: "m".into(),
                    qualified_name: format!("Api.{name}"),
                    signature: "()".into(),
                }
            }).collect(),
        };
        let c = Cancellation::default();
        host.submit(0, &[replacement(&a, 0..32), replacement(&b, 32..33)], &c).unwrap();
        host.apply(&[Change::Edit {
            session: "S1".into(),
            document: Document { uri: a.clone(), version: 2 },
            text: "stop".into(),
        }]).unwrap();
        let request: Request = serde_json::from_value(serde_json::json!({
            "contract":"H1","requestId":"a","workspaceId":"W1","sessionId":"S1",
            "operation":"workspaceSymbol","query":"run","revision":1,"limit":1
        })).unwrap();
        let mut resume = request.clone();
        for _ in 0..32 {
            let page = host.workspace_symbols(&resume, &c).unwrap();
            assert!(page.items.is_empty() && page.next_cursor.is_some());
            resume.cursor = page.next_cursor;
        }
        assert_eq!(host.workspace_symbols(&resume, &c).unwrap().items[0].uri, b);
        let first = symbol_batch(&host, request.clone(), &c).expect("masked window");
        assert!(first.items.is_empty() && !first.complete && first.reason.is_some());
        assert_eq!(first.status, Status::Partial);
        assert_eq!(first.next_cursor, resume.cursor);
        let cancelled = Cancellation::default();
        cancelled.cancel();
        assert!(matches!(symbol_batch(&host, resume.clone(), &cancelled), Err(Error::Cancelled)));
        let next = symbol_batch(&host, resume.clone(), &c).unwrap();
        assert_eq!(next.items[0].uri, b);
        assert!(!next.complete && next.next_cursor.is_none());
        let mut peer = request.clone();
        peer.session_id = "S2".into();
        assert_eq!(symbol_batch(&host, peer, &c).unwrap().items[0].uri, a);
        host.apply(&[Change::Close { session: "S1".into(), uri: a.clone() }]).unwrap();
        // Closing the draft changes the visible first page even though the
        // saved index revision is unchanged. Discard the old continuation.
        assert!(matches!(symbol_batch(&host, resume.clone(), &c), Err(Error::Stale)));
        resume.cursor = None;
        let restarted = symbol_batch(&host, resume, &c).unwrap();
        assert_eq!(restarted.items[0].uri, a);
        assert_eq!(restarted.items[0].name, "run00");
        assert!(restarted.next_cursor.is_some());
    }
}
