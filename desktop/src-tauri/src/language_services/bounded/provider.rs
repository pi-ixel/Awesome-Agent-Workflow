//! 只做候选查询。常驻 Workspace 按固定 SLICE 重新 attach，单个大文件或
//! Rust 模块闭包需要将本批取得的租约原样传给 H1，并在最后一页后立即释放。
use super::super::{nonce, uri};
use super::{Batch, Cancellation, Error, Item, Language, Scan, ScanReport};
use hyper_lsp_core::{LanguageProvider, MemoryHost, Operation, Request, Status, collect};
use std::{collections::HashMap, sync::Arc};
use url::Url;

impl Scan<'_> {
    pub(super) fn flush(
        &self,
        batch: Batch,
        lang: Language,
        prefix: &str,
        check: &impl Fn(Option<Cancellation>) -> Result<(), String>,
        emit: &mut impl FnMut(String, Item, &str),
        report: &mut ScanReport,
    ) -> Result<(), String> {
        if batch.files.is_empty() {
            return Ok(());
        }
        check(None)?;
        let root = self.root.join(prefix);
        let base = Url::from_directory_path(&root).map_err(|_| "工作区路径无效")?;
        let mut files = super::Files::new();
        let mut paths = HashMap::new();
        for (name, text) in &batch.files {
            check(None)?;
            let key = uri(lang, &root, name).map_err(|_| "符号文件授权已失效")?;
            paths.insert(key.clone(), (name, text));
            files.insert(key, text.clone());
        }
        let id = format!("desktop-{}", nonce());
        let host = Arc::new(MemoryHost::new(base.as_str(), batch.allowance, 1, files));
        let provider: Box<dyn LanguageProvider> = match lang {
            Language::Java => Box::new(hyper_java_lsp::JavaProvider::new(&id, host)),
            Language::Web => Box::new(hyper_web_lsp::create_provider(
                host,
                serde_json::json!({"rootUri":base.as_str()}),
            )),
            Language::Rust => Box::new(
                hyper_rust_lsp::core::create_provider_with_targets(host, base.as_str(), &[])
                    .map_err(|e| format!("{e:?}"))?,
            ),
        };
        report.batches += 1;
        report.peak_estimate = report
            .peak_estimate
            .max(self.budget.in_use().saturating_add(batch.exceptional));
        report.over_target_batches += usize::from(batch.exceptional > 0);
        let handle = match provider.attach(&id, serde_json::Value::Null, batch.allowance) {
            Ok(handle) => handle,
            Err(Error::BudgetExceeded) => {
                report.partial_batches += 1;
                report.budget_failures += 1;
                return Ok(());
            }
            Err(reason) => return Err(format!("{reason:?}")),
        };
        let mut request = Request {
            contract: "H1".into(),
            request_id: nonce().to_string(),
            workspace_id: id,
            session_id: self.session.into(),
            revision: handle.revision(),
            operation: Operation::WorkspaceSymbol,
            document: None,
            position: None,
            query: Some(self.query.into()),
            include_declaration: None,
            limit: Some(100),
            cursor: None,
        };
        // 用倍增检查点检测游标环，避免已交付的页面数耗尽内存预算。
        let mut checkpoint = None;
        let mut advances = 0usize;
        let mut partial = false;
        let result = (|| {
            loop {
                let cancel = Cancellation::default();
                check(Some(cancel.clone()))?;
                let page = collect(provider.as_ref(), &handle, &request, &cancel);
                check(None)?;
                if !page.complete&&page.next_cursor.is_none(){eprintln!("PARTPROV {:?} {:?} n={} first={:?}",lang,page.status,batch.files.len(),batch.files.keys().next());} match page.status {
                    Status::Ok => {}
                    Status::Partial => partial = true,
                    Status::Cancelled | Status::Stale => return Err("符号快照已失效".into()),
                    reason => {
                        report.budget_failures += usize::from(reason == Status::BudgetExceeded);
                        partial = true;
                        break;
                    }
                }
                for item in page.items {
                    check(None)?;
                    let &(path, text) = paths.get(&item.uri).ok_or("符号不在授权范围内")?;
                    if uri(lang, &root, path).as_ref() != Ok(&item.uri) {
                        return Err("符号文件授权已失效".into());
                    }
                    emit(format!("{prefix}{path}"), item, text);
                }
                let Some(next) = page.next_cursor else {
                    partial |= !page.complete;
                    break;
                };
                if next.is_empty()
                    || Some(&next) == request.cursor.as_ref()
                    || Some(&next) == checkpoint.as_ref()
                {
                    partial = true;
                    break;
                }
                advances += 1;
                if advances.is_power_of_two() {
                    checkpoint = Some(next.clone())
                }
                request.cursor = Some(next);
            }
            Ok(())
        })();
        provider.release(&handle, None, "symbol batch finished");
        report.partial_batches += usize::from(partial);
        result
    }
}
