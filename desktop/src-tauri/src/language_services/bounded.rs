//! 超过常驻快照时分批查询符号。结果只作候选，不提供唯一定义或全局完整性结论。
use super::{Files, Language};
use hyper_lsp_core::{Budget, Cancellation, Error, Item, Lease};
use std::{io::Read, path::Path, sync::Arc};
const COUNT: usize = 256;
const BYTES: usize = 4_000_000;
// 仅作加速，不给出位置或完整性结论。遇到非 ASCII 或转义标识符交给语言适配器。
#[derive(Clone, Copy, Default)]
struct Mark([u64; 8]);
impl Mark {
    fn make(bytes: &[u8]) -> Self {
        let mut m = Self::default();
        for w in bytes.windows(3) {
            let k = (w[0].to_ascii_lowercase() as usize * 113
                + w[1].to_ascii_lowercase() as usize * 37
                + w[2].to_ascii_lowercase() as usize)
                & 511;
            m.0[k / 64] |= 1 << (k % 64);
        }
        m
    }
    fn possible(&self, q: Self) -> bool {
        self.0.iter().zip(q.0).all(|(a, b)| a & b == b)
    }
}
#[derive(Default)]
pub struct Hints {
    pub watcher: Option<u64>,
    entries: std::collections::HashMap<String, Mark>,
}
impl Hints {
    pub fn clear(&mut self) {
        self.entries.clear();
    }
    pub fn remove(&mut self, name: &str) {
        self.entries.remove(name);
        if !name.is_ascii() {
            self.clear();
            return;
        }
        // 同时清除大小写别名与被移除子树。
        self.entries.retain(|p, _| {
            !(p.eq_ignore_ascii_case(name)
                || (p.as_bytes().get(name.len()) == Some(&b'/')
                    && p.get(..name.len())
                        .is_some_and(|head| head.eq_ignore_ascii_case(name))))
        });
    }
    pub fn shortlist(&self, q: &str) -> std::collections::HashSet<String> {
        if self.watcher.is_none() || !q.is_ascii() || q.len() < 3 {
            return Default::default();
        }
        let mask = Mark::make(q.as_bytes());
        self.entries
            .iter()
            .filter(|(_, m)| m.possible(mask))
            .take(16)
            .map(|(p, _)| p.clone())
            .collect()
    }
    fn record(&mut self, name: &str, text: &str) {
        self.entries.remove(name);
        if self.watcher.is_none()
            || self.entries.len() >= 12000
            || name.len() > 256
            || text.len() > 16384
            || !text.is_ascii()
            || text.contains('\\')
        {
            return;
        }
        self.entries
            .insert(name.to_string(), Mark::make(text.as_bytes()));
    }
}
pub struct Scan<'a> {
    pub root: &'a Path,
    pub session: &'a str,
    pub budget: &'a Budget,
    pub dirty: &'a Files,
    pub query: &'a str,
}
fn safe_name(name: &str) -> bool {
    !name.contains(['%', '?', ':', '#', '\\', '\0'])
        && name
            .split('/')
            .all(|p| !matches!(p, "" | "." | "..") && !p.ends_with([' ', '.']))
}

mod provider;
#[cfg(test)]
mod tests;

/// 只统计候选扫描的缺口。即使所有计数为零，也不代表整个工作区已经有完整语义。
#[derive(Debug, Default)]
pub struct ScanReport {
    pub batches: usize,
    /// Accounting estimates only. The process-tree gate is measured separately.
    pub peak_estimate: usize,
    pub over_target_batches: usize,
    pub skipped_files: usize,
    pub skipped_crates: usize,
    pub partial_batches: usize,
    pub budget_failures: usize,
}

enum Source {
    Overlay(Arc<str>),
    Disk(std::path::PathBuf, std::fs::File, std::fs::Metadata),
}

impl Source {
    fn len(&self) -> usize {
        match self {
            Self::Overlay(text) => text.len(),
            Self::Disk(_, _, meta) => usize::try_from(meta.len()).unwrap_or(usize::MAX),
        }
    }

    // 仅在为整个输入取得租约后分配。读到末尾前后仍需校验撤权、变长和路径变化。
    fn read(
        self,
        check: &impl Fn(Option<Cancellation>) -> Result<(), String>,
    ) -> Result<Arc<str>, Error> {
        let len = self.len();
        let (path, mut file, meta) = match self {
            Self::Overlay(text) => return Ok(text),
            Self::Disk(path, file, meta) => (path, file, meta),
        };
        let mut data = Vec::new();
        data.try_reserve_exact(len)
            .map_err(|_| Error::BudgetExceeded)?;
        while data.len() < len {
            check(None).map_err(|_| Error::Cancelled)?;
            let start = data.len();
            data.resize(start.saturating_add(64 * 1024).min(len), 0);
            file.read_exact(&mut data[start..])
                .map_err(|_| Error::Stale)?;
        }
        let after = file.metadata().map_err(|_| Error::Stale)?;
        if file.read(&mut [0]).map_err(|_| Error::Stale)? != 0
            || after.len() != meta.len()
            || after.modified().ok() != meta.modified().ok()
            || path.canonicalize().ok().as_ref() != Some(&path)
        {
            return Err(Error::Stale);
        }
        check(None).map_err(|_| Error::Cancelled)?;
        #[cfg(all(test, windows, aaw_navigation))]
        crate::live_navigation::query_probe::read(&path, len as u64, false);
        Ok(String::from_utf8(data).map_err(|_| Error::Invalid)?.into())
    }
}

#[derive(Default)]
struct Batch {
    files: Files,
    bytes: usize,
    allowance: usize,
    leases: Vec<Lease>,
    exceptional: usize,
}

impl Batch {
    // COUNT/BYTES 仅决定何时交付一批。大文件独占一批，Rust 模块闭包不可切开。
    fn full_with(&self, len: usize) -> bool {
        self.exceptional > 0
            || !self.files.is_empty()
                && (self.files.len() >= COUNT || self.bytes.saturating_add(len) > BYTES)
    }

    fn reserve(
        &self,
        budget: &Budget,
        lang: Language,
        name: &str,
        len: usize,
    ) -> Result<(Option<Lease>, usize, usize), Error> {
        // Java、Web 采用 H1 适配器的源文件计费。Rust 没有解析树计费，暂按
        // Web 同等倍率预留。另计原文、路径与批次，覆盖读入缓冲区和 Arc 短时共存。
        let scale = match lang {
            Language::Java => 6,
            Language::Web | Language::Rust => 8,
        };
        let provider = len
            .saturating_mul(scale)
            .saturating_add(1024)
            .saturating_add(name.len())
            .saturating_add(if self.leases.is_empty() { 65_536 } else { 0 });
        let bytes = provider
            .saturating_add(len)
            .saturating_add(name.len().saturating_mul(3));
        match budget.reserve(bytes) {
            Ok(grant) => Ok((Some(grant), provider, 0)),
            // A Java/Web batch is split first. Once an individual file or
            // a Rust module closure is indivisible, keep accounting separately
            // and release it before admitting the next batch.
            Err(Error::BudgetExceeded) if self.files.is_empty() || lang == Language::Rust => {
                Ok((None, provider, bytes))
            }
            Err(e) => Err(e),
        }
    }

    fn retain(&mut self, (lease, allowance, extra): (Option<Lease>, usize, usize), len: usize) {
        self.allowance += allowance;
        self.bytes += len;
        self.exceptional = self.exceptional.saturating_add(extra);
        self.leases.extend(lease);
    }
}

impl Scan<'_> {
    fn open(&self, name: &str) -> Result<Source, Error> {
        if !safe_name(name) {
            return Err(Error::Denied);
        }
        if let Some(text) = self.dirty.get(name) {
            return Ok(Source::Overlay(text.clone()));
        }
        let path = self.root.join(name);
        if path.canonicalize().map_err(|_| Error::Stale)? != path {
            return Err(Error::Denied);
        }
        let file = std::fs::File::open(&path).map_err(|_| Error::Stale)?;
        let meta = file.metadata().map_err(|_| Error::Stale)?;
        if !meta.is_file() {
            return Err(Error::Denied);
        }
        Ok(Source::Disk(path, file, meta))
    }

    pub fn visit(
        &self,
        names: &[String],
        classify: fn(&str) -> Option<Language>,
        check: impl Fn(Option<Cancellation>) -> Result<(), String> + Sync,
        emit: impl FnMut(String, Item, &str),
    ) -> Result<(), String> {
        self.visit_indexed(names, classify, check, emit, None)
            .map(|_| ())
    }

    pub fn visit_indexed(
        &self,
        names: &[String],
        classify: fn(&str) -> Option<Language>,
        check: impl Fn(Option<Cancellation>) -> Result<(), String> + Sync,
        mut emit: impl FnMut(String, Item, &str),
        book: Option<&std::sync::Mutex<Hints>>,
    ) -> Result<ScanReport, String> {
        check(None)?;
        if self.session.is_empty()
            || self.query.trim().is_empty()
            || self.query.len() > 512
            || !self.root.is_dir()
            || self.root.canonicalize().ok().as_deref() != Some(self.root)
        {
            return Err("无效的符号查询或工作区".into());
        }
        let mut report = ScanReport::default();
        let watcher = book.and_then(|b| b.lock().ok()?.watcher);
        let book = book.filter(|_| watcher.is_some());
        let key = Mark::make(self.query.as_bytes());
        let filter = self.query.is_ascii() && self.query.len() >= 3;
        for lang in [Language::Java, Language::Web] {
            let mut batch = Batch::default();
            for name in names {
                check(None)?;
                if classify(name) != Some(lang) {
                    continue;
                }
                let Ok(source) = self.open(name) else {
                    report.skipped_files += 1;
                    continue;
                };
                let len = source.len();
                // 先交付手里的候选，再单独尝试当前文件，不能因一批超额丢掉后续候选。
                let grant = match (!batch.full_with(len))
                    .then(|| batch.reserve(self.budget, lang, name, len))
                {
                    Some(grant) if grant.is_ok() || batch.files.is_empty() => grant,
                    _ => {
                        self.flush(
                            std::mem::take(&mut batch),
                            lang,
                            "",
                            &check,
                            &mut emit,
                            &mut report,
                        )?;
                        batch.reserve(self.budget, lang, name, len)
                    }
                };
                let disk = matches!(&source, Source::Disk(..));
                let (text, grant) = match grant.and_then(|g| source.read(&check).map(|t| (t, g))) {
                    Ok(input) => input,
                    Err(Error::Stale | Error::Cancelled) => return Err("符号快照已失效".into()),
                    Err(reason) => {
                        report.skipped_files += 1;
                        report.budget_failures += usize::from(reason == Error::BudgetExceeded);
                        continue;
                    }
                };
                check(None)?;
                // 旧索引只能加速候选排序。否定结果必须来自当前授权快照。
                if disk && let Some(book) = book {
                    let mut b = book.lock().map_err(|_| "index")?;
                    if b.watcher == watcher {
                        b.record(name, &text);
                        if filter && b.entries.get(name).is_some_and(|m| !m.possible(key)) {
                            continue;
                        }
                    }
                }
                if super::uri(lang, self.root, name).is_err() {
                    report.skipped_files += 1;
                    continue;
                }
                batch.retain(grant, len);
                batch.files.insert(name.clone(), text);
            }
            self.flush(batch, lang, "", &check, &mut emit, &mut report)?;
        }
        if names
            .iter()
            .any(|n| n.ends_with(".rs") && classify(n) == Some(Language::Rust))
            && !names
                .iter()
                .any(|n| n.rsplit('/').next() == Some("Cargo.toml"))
        {
            report.skipped_crates += 1;
        }
        self.crates(names, &check, &mut emit, &mut report)?;
        check(None)?;
        Ok(report)
    }

    fn crates(
        &self,
        names: &[String],
        check: &(impl Fn(Option<Cancellation>) -> Result<(), String> + Sync),
        emit: &mut impl FnMut(String, Item, &str),
        report: &mut ScanReport,
    ) -> Result<(), String> {
        // 只有授权清单能证明文件不存在。清单已排序时复用它，避免建立全量内容快照。
        let sorted = names.is_sorted();
        for manifest in names {
            check(None)?;
            let Some(prefix) = manifest
                .strip_suffix("Cargo.toml")
                .filter(|p| p.is_empty() || p.ends_with('/'))
            else {
                continue;
            };
            let base = self.root.join(prefix);
            if !safe_name(manifest) || base.canonicalize().ok().as_ref() != Some(&base) {
                report.skipped_crates += 1;
                continue;
            }
            let mut batch = Batch::default();
            // Core 的 Budget 没有剩余额度 getter。每次读取前原子申请实际输入的租约，
            // 因此不再用另一个常数覆盖预算。闭包不完整时绝不将孤立模块交给适配器。
            let inputs = hyper_rust_lsp::bounded_crate(names.len(), usize::MAX, |rel, cap| {
                check(None).map_err(|_| Error::Cancelled)?;
                let name = format!("{prefix}{rel}");
                if !safe_name(&name) {
                    return Err(Error::Denied);
                }
                let authorized = if sorted {
                    names.binary_search(&name).is_ok()
                } else {
                    names.contains(&name)
                };
                if !authorized {
                    return Ok(None);
                }
                let source = self.open(&name)?;
                let len = source.len();
                if len > cap {
                    return Err(Error::BudgetExceeded);
                }
                let grant = batch.reserve(self.budget, Language::Rust, &name, len)?;
                let text = source.read(check)?;
                batch.retain(grant, len);
                Ok(Some(text))
            });
            check(None)?;
            match inputs {
                Ok(files) => {
                    batch.files = files.into_iter().collect();
                    self.flush(batch, Language::Rust, prefix, check, emit, report)?;
                }
                Err(Error::Stale | Error::Cancelled) => return Err("Rust 快照已失效".into()),
                Err(reason) => {
                    report.skipped_crates += 1;
                    report.budget_failures += usize::from(reason == Error::BudgetExceeded);
                }
            }
        }
        Ok(())
    }
}
