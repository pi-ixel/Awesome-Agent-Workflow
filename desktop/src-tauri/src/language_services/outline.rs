use super::*;
use hyper_lsp_core::hosted::{Hosted, RelationKind};
use serde_json::{Value, json};

const WIDTH: usize = 200;

#[derive(Default)]
pub struct OutlineWindow {
    pub offset: usize,
    /// 指定方向时 visible 必须是单个声明的精确选择区间。
    pub down: Option<bool>,
}

pub struct Outline {
    pub items: Vec<Value>,
    pub reason: Option<String>,
    pub next: Option<usize>,
    pub previous: Option<usize>,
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
        self.outline_window(
            path,
            source,
            visible,
            generation,
            cancel,
            OutlineWindow::default(),
            |_| true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn outline_window(
        &self,
        path: &str,
        source: &str,
        visible: Option<Range>,
        generation: &(dyn Fn() -> u64 + Sync),
        cancel: &Cancellation,
        window: OutlineWindow,
        allowed: impl Fn(&str) -> bool,
    ) -> Result<Option<Outline>> {
        let offset = window.offset;
        let summary = visible.is_some() && window.down.is_none();
        if !offset.is_multiple_of(WIDTH)
            || (summary && offset != 0)
            || (visible.is_none() && window.down.is_some())
        {
            return Err(Error::Invalid);
        }
        if !self.valid || self.session.is_empty() {
            return Err(Error::Stale);
        }
        let uri = source_uri(self.language, &self.root, path)?;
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
            WIDTH,
        );
        let mut out = Outline {
            items: vec![],
            reason: None,
            previous: offset.checked_sub(WIDTH),
            next: None,
        };
        let mut groups = BTreeMap::<(Range, bool), (usize, usize)>::new();
        let mut scanned = 0usize;
        let mut marker = None;
        let mut hops = 0usize;
        loop {
            macro_rules! consume {
                ($page:expr,$entry:ident,$value:expr) => {{
                    let page = $page;
                    if !view.is_current(page.query(), cancel) {
                        return Err(Error::Stale);
                    }
                    match page.status {
                        Status::Unsupported if hops == 0 => return Ok(None),
                        Status::Ok | Status::Partial => {}
                        Status::BudgetExceeded => return Err(Error::BudgetExceeded),
                        Status::Stale => return Err(Error::Stale),
                        Status::Cancelled => return Err(Error::Cancelled),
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
                        let row = $value;
                        if !summary {
                            scanned += 1;
                            if scanned <= offset {
                                continue;
                            }
                            if out.items.len() == WIDTH {
                                out.next = Some(scanned - 1);
                                if !view.is_current(&q, cancel) {
                                    return Err(Error::Stale);
                                }
                                return Ok(Some(out));
                            }
                        }
                        out.items.push(row);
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
                // 仅在这一页内保留最近目标，翻页必须重新读取。
                let mut targets = page_reads::Targets::new(self, snapshot.revision, |file| file);
                consume!(view.relations(&q, cancel), r, {
                    let down = matches!(
                        r.kind,
                        RelationKind::ImplementedBy | RelationKind::OverriddenBy
                    );
                    if window.down.is_some_and(|expected| {
                        expected != down || visible != Some(r.source.selection)
                    }) {
                        continue;
                    }
                    let target = self.resolve_path(&r.target.document.uri)?;
                    if !allowed(&target) {
                        out.reason.get_or_insert_with(|| "dirty".into());
                        continue;
                    }
                    // 仅为可见声明和方向保留一个箭头，不能按行号合并同一行的不同声明。
                    if summary {
                        let (index, count) = groups
                            .entry((r.source.selection, down))
                            .or_insert((out.items.len(), 0));
                        *count += 1;
                        if *count > 1 {
                            out.items[*index]["targetCount"] = json!(*count);
                            continue;
                        }
                    }
                    let text = targets.read(&r.target.document.uri)?;
                    if text.version != r.target.document.version {
                        return Err(Error::Stale);
                    }
                    let range = r.target.selection;
                    let a = hyper_lsp_core::byte_offset(&text.text, range.start)
                        .map_err(|_| Error::Invalid)?;
                    let b = hyper_lsp_core::byte_offset(&text.text, range.end)
                        .map_err(|_| Error::Invalid)?;
                    // 目标必须是提供方明确给出的非空 UTF-16 选区，名称按原文保留。
                    // 合法的长标识符不能让同一可见区的其余声明一起失效。
                    let name = text
                        .text
                        .get(a..b)
                        .filter(|s| !s.is_empty())
                        .ok_or(Error::Invalid)?;
                    json!({"relative":target,"name":name,"kind":format!("{:?}",r.kind),"range":range,"line":range.start.line+1,"origin":r.source.selection,"symbolId":r.source.symbol_id,"targetId":r.target.symbol_id,"down":down,"exact":r.confidence==Confidence::Exact})
                })
            };
            if !view.is_current(&q, cancel) {
                return Err(Error::Stale);
            }
            match next {
                Some(n) => {
                    if visible.is_none() && out.items.len() == WIDTH {
                        out.next = Some(scanned);
                        return Ok(Some(out));
                    }
                    let cursor = n.cursor().ok_or(Error::Invalid)?;
                    if marker.as_deref() == Some(cursor) {
                        return Err(Error::Invalid);
                    }
                    hops += 1;
                    if hops.is_power_of_two() {
                        marker = Some(cursor.to_owned());
                    }
                    q = n;
                }
                None if offset != 0 && out.items.is_empty() => return Err(Error::Stale),
                None => return Ok(Some(out)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn java_long_identifier_keeps_other_visible_arrows_and_exact_ranges() {
        let root = tempfile::tempdir().unwrap();
        let long = "长".repeat(342);
        assert!(long.len() > 1024);
        let api =
            format!("package p; interface Api {{ void {long}(Long id); void run(Long id); }}");
        let implementation = format!(
            "package p; class Impl implements Api {{ public void {long}(Long id) {{}} public void run(Long id) {{}} }}"
        );
        let files = Files::from([
            ("Api.java".into(), Arc::from(api.as_str())),
            ("Impl.java".into(), Arc::from(implementation.as_str())),
        ]);
        let workspace =
            Workspace::attach(root.path(), "editor", files, &Budget::new(SLICE)).unwrap();
        let visible = Range {
            start: Position {
                line: 0,
                character: 0,
            },
            end: position(&api, api.len()).unwrap(),
        };
        let cancel = Cancellation::default();
        let page = workspace
            .outline("Api.java", &api, Some(visible), &|| 1, &cancel)
            .unwrap()
            .unwrap();
        for name in [long.as_str(), "run"] {
            let row = page.items.iter().find(|item| item["name"] == name).unwrap();
            assert_eq!(row["relative"], "Impl.java");
            assert_eq!(row["down"], true);
            assert_eq!(row["exact"], true);
            let origin: Range = serde_json::from_value(row["origin"].clone()).unwrap();
            let target: Range = serde_json::from_value(row["range"].clone()).unwrap();
            for (text, range) in [(api.as_str(), origin), (implementation.as_str(), target)] {
                let start = byte_offset(text, range.start).unwrap();
                let end = byte_offset(text, range.end).unwrap();
                assert_eq!(&text[start..end], name);
            }
            let selected = workspace
                .outline_window(
                    "Api.java",
                    &api,
                    Some(origin),
                    &|| 1,
                    &cancel,
                    OutlineWindow {
                        offset: 0,
                        down: Some(true),
                    },
                    |_| true,
                )
                .unwrap()
                .unwrap();
            assert_eq!(selected.items.len(), 1);
            assert_eq!(selected.items[0]["range"], row["range"]);
            assert_eq!(selected.items[0]["name"], name);
        }
    }
}
