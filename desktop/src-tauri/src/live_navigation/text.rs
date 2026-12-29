use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use regex::{Regex, RegexBuilder};
use ring::{digest, hmac};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

mod literal;

enum Pattern {
    Line(Regex),
    Stream(literal::Literal),
}

type Stamp = Option<(u64, std::time::SystemTime)>;
struct Filters {
    pattern: Pattern,
    include: Option<Regex>,
    omit: Option<Regex>,
}
// 掩码只匹配现有清单中的相对路径，不解析为文件系统路径。
fn masks(input: &Value) -> Result<Option<Regex>> {
    let raw = input.as_str().unwrap_or("").trim().replace('\\', "/");
    if raw.len() > 1024 {
        return Err("文件掩码过长".into());
    }
    let mut patterns = vec![];
    for mask in raw
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if mask.starts_with('/')
            || mask.contains(':')
            || mask.split('/').any(|s| matches!(s, ".." | "."))
        {
            return Err("文件掩码仅支持相对路径".into());
        }
        let mut out = if mask.contains('/') {
            String::new()
        } else {
            String::from("(?:.*/)?")
        };
        let mut chars = mask.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '*' if chars.next_if_eq(&'*').is_some() => {
                    if chars.next_if_eq(&'/').is_some() {
                        out.push_str("(?:.*/)?")
                    } else {
                        out.push_str(".*")
                    }
                }
                '*' => out.push_str("[^/]*"),
                '?' => out.push_str("[^/]"),
                _ => out.push_str(&regex::escape(&ch.to_string())),
            }
        }
        patterns.push(out)
    }
    if patterns.is_empty() {
        return Ok(None);
    }
    RegexBuilder::new(&format!(r"\A(?:{})\z", patterns.join("|")))
        .case_insensitive(true)
        .size_limit(512 * 1024)
        .dfa_size_limit(256 * 1024)
        .build()
        .map(Some)
        .map_err(|_| "文件掩码过于复杂".into())
}
impl Filters {
    fn compile(input: &Value, query: &str) -> Result<Self> {
        if input["regex"] == true && query.contains(['\r', '\n']) {
            return Err("正则表达式当前仅匹配单行，跨行查找文字请关闭正则表达式".into());
        }
        // Short, single-line literals keep the regex engine's fast literal path.
        // Longer ones need no regex expansion, and may cross page/file-read boundaries.
        if input["regex"] != true && (query.len() > 2048 || query.contains(['\r', '\n'])) {
            return Ok(Self {
                pattern: Pattern::Stream(literal::Literal::new(input, query)?),
                include: masks(&input["includeMask"])?,
                omit: masks(&input["excludeMask"])?,
            });
        }
        let mut expr = if input["regex"] == true {
            query.to_string()
        } else {
            regex::escape(query)
        };
        if input["wholeWord"] == true {
            expr = format!(r"\b{{start-half}}(?:{expr})\b{{end-half}}")
        }
        let pattern = RegexBuilder::new(&expr)
            .case_insensitive(input["caseSensitive"] == false)
            .size_limit(2 * 1024 * 1024)
            .dfa_size_limit(512 * 1024)
            .build()
            .map_err(|_| "正则表达式无效或过于复杂")?;
        Ok(Self {
            pattern: Pattern::Line(pattern),
            include: masks(&input["includeMask"])?,
            omit: masks(&input["excludeMask"])?,
        })
    }
    fn accepts(&self, path: &str) -> bool {
        self.include.as_ref().is_none_or(|m| m.is_match(path))
            && !self.omit.as_ref().is_some_and(|m| m.is_match(path))
    }
}
const PAGE_ROWS: usize = 32;
const CHUNK: usize = 64 * 1024;

type Reader = Box<dyn BufRead + Send>;

// 草稿只引用提交查询时已授权的 Arc，避免为分页或回卷再复制一整份文本。
struct Draft(Arc<str>);
impl AsRef<[u8]> for Draft {
    fn as_ref(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

struct Stream {
    path: PathBuf,
    reader: Reader,
    line: u64,
    stamp: Stamp,
    position: u64,
    buffer: Vec<u8>,
    leases: Vec<hyper_lsp_core::Lease>,
    over_target: bool,
    skip: bool,
    skip_lf: bool,
    current: Option<Line>,
    literal: Option<literal::Scanner>,
}

struct Line {
    raw: String,
    end: usize,
    offset: u64,
    from: usize,
    previous: usize,
    units: usize,
    evidence: Option<String>,
}

enum Advance {
    Hit(usize, usize, usize, usize),
    Empty,
    End,
}

pub(super) struct Cursor {
    id: String,
    seq: u64,
    epoch: u64,
    index: Arc<Search>,
    at: usize,
    dirty: Files,
    editor: std::collections::BTreeSet<String>,
    blocked: std::collections::BTreeSet<String>,
    seen_dirty: usize,
    waiting: Option<PathBuf>,
    peak_line_bytes: usize,
    over_target_line_bytes: usize,
    stream: Option<Stream>,
    filters: Filters,
    offset: u64,
    requested: u64,
    empty_skipped: bool,
    folder: String,
    exclude: String,
    extensions: Vec<String>,
    partial: bool,
    key: hmac::Key,
}

fn stamp(path: &Path) -> Stamp {
    if path.canonicalize().ok()? != path {
        return None;
    }
    let m = path.metadata().ok()?;
    if !m.is_file() {
        return None;
    }
    Some((m.len(), m.modified().ok()?))
}

// 每次查询独立密钥。确认时先验证回传行，再访问文件。即便滚动到数万条以后，
// 也无需为旧命中保留文件列表、源文本或逐行缓存。
fn new_key() -> Result<hmac::Key> {
    hmac::Key::generate(hmac::HMAC_SHA256, &ring::rand::SystemRandom::new())
        .map_err(|_| "无法生成本次查询的校验密钥".into())
}

fn signed_row(row: &Value, evidence: &str) -> Result<Vec<u8>> {
    serde_json::to_vec(&(
        evidence,
        &row["path"],
        &row["line"],
        &row["column"],
        &row["endLine"],
        &row["endColumn"],
        &row["hitByte"],
        &row["endByte"],
        &row["matched"],
        &row["matchedTruncated"],
        &row["snippet"],
        &row["snippetOffset"],
        &row["dirty"],
    ))
    .map_err(|_| STALE.into())
}

fn sign(row: &mut Value, key: &hmac::Key, evidence: &str) -> Result<()> {
    let signature = hmac::sign(key, &signed_row(row, evidence)?);
    row["proof"] = json!(format!("{evidence}.{}", BASE64.encode(signature)));
    Ok(())
}

fn confirm(
    root: &Path,
    key: &hmac::Key,
    row: &Value,
    draft: Option<&str>,
    check: impl Fn() -> Result<()>,
) -> Result<bool> {
    check()?;
    let Some((evidence, signature)) = row["proof"]
        .as_str()
        .and_then(|proof| proof.split_once('.'))
    else {
        return Ok(false);
    };
    let Ok(tag) = BASE64.decode(signature) else {
        return Ok(false);
    };
    if hmac::verify(key, &signed_row(row, evidence)?, &tag).is_err() {
        return Ok(false);
    }
    let (start, len, version, hash): (u64, u64, Stamp, String) =
        serde_json::from_slice(&BASE64.decode(evidence).map_err(|_| STALE)?).map_err(|_| STALE)?;
    let path = Path::new(string(row, "path")?);
    let target = root.join(path.strip_prefix(display_path(root)).map_err(|_| STALE)?);
    if row["dirty"] == true && version.is_none() {
        let Some(text) = draft else { return Ok(false) };
        let range = usize::try_from(start).map_err(|_| STALE)?
            ..usize::try_from(start.checked_add(len).ok_or(STALE)?).map_err(|_| STALE)?;
        let Some(line) = text.get(range) else {
            return Ok(false);
        };
        let mut digest = digest::Context::new(&digest::SHA256);
        for chunk in line.as_bytes().chunks(CHUNK) {
            check()?;
            digest.update(chunk);
        }
        let valid = BASE64.encode(digest.finish()) == hash;
        check()?;
        return Ok(valid);
    }
    if row["dirty"] != false || version.is_none() || version != stamp(&target) {
        return Ok(false);
    }
    let Ok(mut file) = std::fs::File::open(&target) else {
        return Ok(false);
    };
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Ok(false);
    }
    let mut digest = digest::Context::new(&digest::SHA256);
    let mut left = len;
    let mut chunk = [0; 8192];
    while left != 0 {
        check()?;
        let n = left.min(chunk.len() as u64) as usize;
        if file.read_exact(&mut chunk[..n]).is_err() {
            return Ok(false);
        }
        digest.update(&chunk[..n]);
        left -= n as u64;
    }
    check()?;
    Ok(version == stamp(&target) && BASE64.encode(digest.finish()) == hash)
}

impl Line {
    fn new(raw: String, offset: u64) -> Self {
        Self {
            end: raw.trim_end_matches(['\n', '\r']).len(),
            raw,
            offset,
            from: 0,
            previous: 0,
            units: 0,
            evidence: None,
        }
    }

    // 记录原行内的搜索位置。find_at 保留 ^、$ 和单词边界所需的上下文。
    fn next(&mut self, pattern: &Regex) -> Advance {
        let text = &self.raw[..self.end];
        if self.from > self.end {
            return Advance::End;
        }
        let Some(m) = pattern.find_at(text, self.from) else {
            return Advance::End;
        };
        if m.is_empty() {
            self.from = if m.end() == self.end {
                self.end + 1
            } else {
                text.ceil_char_boundary(m.end() + 1)
            };
            return Advance::Empty;
        }
        let column = self.units + text[self.previous..m.start()].encode_utf16().count() + 1;
        self.units = column - 1 + m.as_str().encode_utf16().count();
        self.previous = m.end();
        self.from = m.end();
        Advance::Hit(m.start(), m.end(), column, self.units + 1)
    }

    fn hit(
        &mut self,
        key: &hmac::Key,
        path: &Path,
        line: u64,
        version: Stamp,
        (start, end, column, end_column): (usize, usize, usize, usize),
    ) -> Result<Value> {
        // 命中范围始终完整。超长正则匹配只传展示前缀，不能把整行塞进 IPC 或缓存。
        let text = &self.raw[..self.end];
        let shown = text.floor_char_boundary((start + 256).min(end));
        let left = text.ceil_char_boundary(start.saturating_sub(90));
        let right = text.floor_char_boundary((shown + 120).min(text.len()));
        let mut row = json!({
            "path":display_path(path),"line":line,"column":column,"endColumn":end_column,
            "hitByte":self.offset + start as u64,"endByte":self.offset + end as u64,
            "matched":&text[start..shown],"matchedTruncated":shown!=end,"snippet":&text[left..right],
            "snippetOffset":text[left..start].encode_utf16().count(),"dirty":version.is_none()
        });
        if self.evidence.is_none() {
            let hash = BASE64.encode(digest::digest(&digest::SHA256, self.raw.as_bytes()));
            let bytes = serde_json::to_vec(&(self.offset, self.raw.len(), version, hash))
                .map_err(|_| STALE)?;
            self.evidence = Some(BASE64.encode(bytes));
        }
        let evidence = self.evidence.as_deref().ok_or(STALE)?;
        sign(&mut row, key, evidence)?;
        Ok(row)
    }
}

impl Stream {
    fn open(path: PathBuf, draft: Option<&Arc<str>>) -> Option<Self> {
        let (reader, stamp): (Reader, _) = match draft {
            Some(text) => {
                stamp(&path)?;
                (Box::new(std::io::Cursor::new(Draft(text.clone()))), None)
            }
            None => {
                let version = stamp(&path)?;
                let file = std::fs::File::open(&path).ok()?;
                let meta = file.metadata().ok()?;
                if !meta.is_file()
                    || (meta.len(), meta.modified().ok()?) != version
                    || stamp(&path) != Some(version)
                {
                    return None;
                }
                let mut reader = BufReader::new(file);
                // 两个 UTF-8 扫描器都会把首块 NUL 当作二进制结束。先识别
                // UTF-16 BOM，交由调用方报告未覆盖，不消费缓冲或伪造字节位置。
                let prefix = reader.fill_buf().ok()?;
                if prefix.starts_with(&[0xff, 0xfe]) || prefix.starts_with(&[0xfe, 0xff]) {
                    return None;
                }
                (Box::new(reader), Some(version))
            }
        };
        Some(Self {
            path,
            reader,
            line: 0,
            stamp,
            position: 0,
            buffer: vec![],
            leases: vec![],
            over_target: false,
            skip: false,
            skip_lf: false,
            current: None,
            literal: None,
        })
    }

    fn release_buffer(&mut self) {
        if self.buffer.capacity() > CHUNK {
            self.buffer = vec![];
        }
        self.buffer.clear();
        self.leases.clear();
        self.over_target = false;
    }

    fn append(&mut self, bytes: &[u8]) -> bool {
        // 64 KiB 是每次读入的上限。更长的行跨读、跨页面保留，增量申请全局预算。
        let needed = self.buffer.len().saturating_add(bytes.len());
        if needed > self.buffer.capacity() {
            let next = needed.next_multiple_of(if needed > 1024 * 1024 {
                1024 * 1024
            } else {
                CHUNK
            });
            if next > CHUNK {
                let budget = BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000)));
                // A regular expression can depend on the entire line. Preserve the
                // match and report an overrun instead of silently skipping the line.
                match budget.reserve(next - self.buffer.capacity()) {
                    Ok(lease) => self.leases.push(lease),
                    Err(_) => self.over_target = true,
                }
            }
            if self
                .buffer
                .try_reserve_exact(next - self.buffer.len())
                .is_err()
            {
                return false;
            }
        }
        self.buffer.extend_from_slice(bytes);
        true
    }

    // 一步只读一个块或一行。页面时间到后，未读完的行和正在匹配的行都能续读。
    fn read_chunk(&mut self, chunk: &mut Vec<u8>, partial: &mut bool) -> bool {
        chunk.clear();
        let Ok(bytes) = self.reader.fill_buf() else {
            *partial = true;
            return false;
        };
        // CRLF may cross a buffer or a page boundary. A standalone CR also
        // terminates the line, matching the editor's normalized document.
        if std::mem::take(&mut self.skip_lf) && bytes.first() == Some(&b'\n') {
            self.reader.consume(1);
            self.position += 1;
            return true;
        }
        let bytes = &bytes[..bytes.len().min(CHUNK)];
        let end = bytes.iter().position(|&b| matches!(b, b'\r' | b'\n'));
        let n = end.map_or(bytes.len(), |at| at + 1);
        chunk.extend_from_slice(&bytes[..n]);
        self.reader.consume(n);
        self.skip_lf = chunk.last() == Some(&b'\r');
        if n == 0 && self.buffer.is_empty() && !self.skip {
            *partial |= self.stamp.is_some() && self.stamp != stamp(&self.path);
            return false;
        }
        if chunk.contains(&0) {
            *partial |= self.line > 0 || !self.buffer.is_empty();
            return false;
        }
        self.position += n as u64;
        if !self.skip && !self.append(chunk) {
            self.skip = true;
            *partial = true;
            self.release_buffer();
        }
        if n != 0 && end.is_none() {
            return true;
        }
        self.line += 1;
        if std::mem::take(&mut self.skip) {
            return true;
        }
        let mut bytes = std::mem::take(&mut self.buffer);
        let mut start = self.position - bytes.len() as u64;
        if start == 0 && self.stamp.is_some() && bytes.starts_with(b"\xef\xbb\xbf") {
            bytes.drain(..3);
            start += 3;
        }
        match String::from_utf8(bytes) {
            Ok(raw) => self.current = Some(Line::new(raw, start)),
            Err(_) => {
                *partial = true;
                self.release_buffer();
            }
        }
        true
    }

    fn finish_line(&mut self) {
        if let Some(line) = self.current.take() {
            self.buffer = line.raw.into_bytes();
        }
        self.release_buffer();
    }
}

fn folder(v: &Value) -> Result<String> {
    let p = v.as_str().unwrap_or("").trim().replace('\\', "/");
    if p.is_empty() {
        return Ok(p);
    }
    if p.starts_with('/') || p.contains(':') || p.split('/').any(|x| matches!(x, "." | "..")) {
        return Err("仅支持项目相对目录".into());
    }
    Ok(format!("{}/", p.trim_end_matches('/')))
}

impl Cursor {
    fn rewind(&mut self) {
        self.at = 0;
        self.seen_dirty = 0;
        self.waiting = None;
        self.offset = 0;
        self.stream = None;
    }

    fn accepts(&self, name: &str) -> bool {
        name.starts_with(&self.folder)
            && self.filters.accepts(name)
            && (self.exclude.is_empty() || !name.starts_with(&self.exclude))
            && (self.extensions.is_empty()
                || self
                    .extensions
                    .iter()
                    .any(|ext| name.to_ascii_lowercase().ends_with(&format!(".{ext}"))))
    }

    fn page(&mut self, root: &Path, target: u64, check: impl Fn() -> Result<()>) -> Result<Value> {
        // offset 是命中序号，不是行号或读入字节数。向后翻页时在同一个固定索引上重放。
        // 追赶过程中到达时间片边界会返回空页，下一次仍用目标 offset 继续。
        if target < self.offset {
            self.rewind();
        }
        let start = Instant::now();
        let mut done = false;
        let mut buf = Vec::new();
        let mut rows = Vec::with_capacity(PAGE_ROWS);
        while start.elapsed() < Duration::from_millis(32) && rows.len() < PAGE_ROWS {
            check()?;
            if let Some(path) = self.waiting.as_ref() {
                if !rows.is_empty() {
                    break;
                }
                return Ok(json!({"needDraft":display_path(path), "offset":target}));
            }
            if self.stream.is_none() {
                let (path, end, warning) = self.index.next_file(&mut self.at)?;
                let Some(name) = path else {
                    done = end;
                    self.partial |=
                        warning || (end && self.seen_dirty < self.dirty.len() + self.editor.len());
                    break;
                };
                let path = root.join(&name);
                let key = project_key(&display_path(&path));
                let draft = self.dirty.get(&key);
                let editor = self.editor.contains(&key);
                self.seen_dirty += usize::from(draft.is_some() || editor);
                if !self.accepts(&name) {
                    continue;
                }
                if self.blocked.contains(&key) {
                    self.partial = true;
                    continue;
                }
                if editor {
                    self.waiting = Some(path);
                    continue;
                }
                let Some(stream) = Stream::open(path, draft) else {
                    self.partial = true;
                    continue;
                };
                self.stream = Some(stream);
            }
            let f = self.stream.as_mut().ok_or(STALE)?;
            let pattern = match &self.filters.pattern {
                Pattern::Stream(needle) => {
                    let scanner = f.literal.get_or_insert_with(Default::default);
                    match scanner.next(
                        needle, &mut f.reader, &f.path, f.stamp, &self.key, &check, &mut self.partial,
                    )? {
                        literal::Step::More => {}
                        literal::Step::Done => {
                            self.partial |= f.stamp.is_some() && f.stamp != stamp(&f.path);
                            self.stream = None;
                        }
                        literal::Step::Hit(row) => {
                            if self.offset >= target {
                                rows.push(row);
                            }
                            self.offset += 1;
                        }
                    }
                    continue;
                }
                Pattern::Line(pattern) => pattern,
            };
            let Some(line) = f.current.as_mut() else {
                if !f.read_chunk(&mut buf, &mut self.partial) {
                    self.stream = None;
                } else {
                    let allocated = f
                        .current
                        .as_ref()
                        .map_or(f.buffer.capacity(), |line| line.raw.capacity());
                    self.peak_line_bytes = self.peak_line_bytes.max(allocated);
                    if f.over_target {
                        self.over_target_line_bytes = self.over_target_line_bytes.max(allocated);
                    }
                }
                continue;
            };
            let point = match line.next(pattern) {
                Advance::Hit(a, b, col, end) => (a, b, col, end),
                Advance::Empty => {
                    self.empty_skipped = true;
                    continue;
                }
                Advance::End => {
                    f.finish_line();
                    continue;
                }
            };
            if self.offset >= target {
                rows.push(line.hit(&self.key, &f.path, f.line, f.stamp, point)?);
            }
            self.offset += 1;
        }
        self.requested = if done {
            self.offset
        } else {
            target.max(self.offset)
        };
        Ok(json!({
            "items":rows,"done":done,"partial":self.partial,"emptySkipped":self.empty_skipped,
            "peakLineBytes":self.peak_line_bytes,"overTargetLineBytes":self.over_target_line_bytes,
            "offset":target.min(self.requested),"nextOffset":self.requested,"scanned":self.offset
        }))
    }
}

#[derive(serde::Deserialize)]
struct TextDraft {
    path: String,
    text: String,
}

impl Cursor {
    fn add_drafts(&mut self, root: &Path, segmented: Files, changes: Vec<String>) {
        // Match the catalog's literal file names. Only next_file may introduce
        // a search result; a missing draft cannot authorize a new path.
        for (name, text) in segmented {
            self.dirty
                .insert(project_key(&display_path(&root.join(name))), text);
        }
        let prefix = format!(
            "{}/",
            project_key(&display_path(root)).trim_end_matches('/')
        );
        for doc in changes {
            let key = project_key(&doc);
            let Some(relative) = key.strip_prefix(&prefix) else {
                continue;
            };
            if relative
                .split('/')
                .any(|part| matches!(part, "" | "." | ".."))
            {
                continue;
            }
            if self.dirty.contains_key(&key) || !self.editor.insert(key.clone()) {
                self.blocked.insert(key);
                self.partial = true;
                continue;
            }
        }
    }

    fn supply(&mut self, draft: TextDraft) -> Result<()> {
        let path = self.waiting.as_ref().ok_or(STALE)?;
        if project_key(&display_path(path)) != project_key(&draft.path) || draft.text.contains('\0')
        {
            return Err(STALE.into());
        }
        // A disappeared file must not fall back to the saved copy. Only the
        // active stream owns the draft. Advancing or rewinding releases it.
        self.stream = Stream::open(
            self.waiting.take().ok_or(STALE)?,
            Some(&Arc::from(draft.text)),
        );
        self.partial |= self.stream.is_none();
        Ok(())
    }
}

impl Scope {
    pub(super) fn text_query(
        &self,
        seq: u64,
        mut input: Value,
        windows: &Windows,
    ) -> Result<Value> {
        self.verify()?;
        let id = string(&input, "id")?.to_owned();
        // The very first text search may reuse the directory listing even
        // without a preceding semantic lookup or status poll.
        let _foreground = (input["op"] != "textClose").then(|| self.indexing.foreground());
        if _foreground.is_some() {
            self.indexing.check_saved(self)?;
        }
        let mut slot = self.text.lock().map_err(|_| STALE)?;
        if input["op"] == "textClose" {
            if slot.as_ref().is_some_and(|c| c.id == id) {
                slot.take();
            }
            return Ok(Value::Null);
        }
        if input["op"] == "text" {
            let epoch = self.epoch.load(Ordering::Acquire);
            self.check(seq, epoch)?;
            slot.take();
            let filters = Filters::compile(&input, string(&input, "query")?)?;
            let dirty = windows.overlays(&self.root, &self.key, true)?;
            let changes = match input.get_mut("draftPaths") {
                Some(docs) => serde_json::from_value(docs.take()).map_err(|_| STALE)?,
                None => vec![],
            };
            let mut cursor = Cursor {
                id: id.clone(),
                seq,
                epoch,
                index: self.index(),
                at: 0,
                dirty: Files::new(),
                editor: Default::default(),
                blocked: Default::default(),
                seen_dirty: 0,
                waiting: None,
                peak_line_bytes: 0,
                over_target_line_bytes: 0,
                stream: None,
                filters,
                offset: 0,
                requested: 0,
                empty_skipped: false,
                folder: folder(&input["folder"])?,
                exclude: folder(&input["exclude"])?,
                extensions: input["extensions"]
                    .as_str()
                    .unwrap_or("")
                    .split(',')
                    .map(|s| {
                        s.trim()
                            .trim_start_matches("*.")
                            .trim_start_matches('.')
                            .to_ascii_lowercase()
                    })
                    .filter(|s| !s.is_empty())
                    .collect(),
                partial: false,
                key: new_key()?,
            };
            cursor.add_drafts(&self.root, dirty, changes);
            self.check(seq, epoch)?;
            *slot = Some(cursor);
        }
        let c = slot
            .as_mut()
            .filter(|c| c.id == id && c.seq == seq)
            .ok_or(STALE)?;
        let epoch = c.epoch;
        let check = || self.check(seq, epoch);
        check()?;
        let supplied: Option<TextDraft> = input
            .get_mut("draft")
            .map(|v| serde_json::from_value(v.take()).map_err(|_| STALE))
            .transpose()?;
        let page = if input["op"] == "textConfirm" {
            let row = &input["row"];
            let mut draft = None;
            if row["dirty"] == true {
                let (root, name) = self.locate(Path::new(string(row, "path")?))?;
                if root != &self.root {
                    return Err(STALE.into());
                }
                let key = project_key(&display_path(&root.join(name)));
                if c.editor.contains(&key) && !c.blocked.contains(&key) {
                    draft = supplied
                        .as_ref()
                        .filter(|d| project_key(&d.path) == key)
                        .map(|d| d.text.as_str());
                }
            }
            json!(confirm(&self.root, &c.key, row, draft, check)?)
        } else {
            if let Some(doc) = supplied {
                c.supply(doc)?;
            }
            let target = match input.get("offset") {
                None => c.requested,
                Some(v) => v.as_u64().ok_or("无效的文本搜索偏移量")?,
            };
            c.page(&self.root, target, check)?
        };
        self.verify()?;
        check()?;
        Ok(page)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    mod encoded_tests;

    fn search(root: &Path, query: &str, dirty: Files) -> Cursor {
        Cursor {
            id: "test".to_owned(),
            seq: 1,
            epoch: 1,
            index: Search::start(root.to_owned()),
            at: 0,
            dirty: dirty
                .into_iter()
                .map(|(name, text)| (project_key(&display_path(&root.join(name))), text))
                .collect(),
            editor: Default::default(),
            blocked: Default::default(),
            seen_dirty: 0,
            waiting: None,
            peak_line_bytes: 0,
            over_target_line_bytes: 0,
            stream: None,
            filters: Filters::compile(&json!({"regex":true}), query).unwrap(),
            offset: 0,
            requested: 0,
            empty_skipped: false,
            folder: String::new(),
            exclude: String::new(),
            extensions: vec![],
            partial: false,
            key: new_key().unwrap(),
        }
    }

    fn page(c: &mut Cursor, root: &Path, target: u64) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let result = c.page(root, target, || Ok(())).unwrap();
            let items = result["items"].as_array().unwrap();
            assert!(items.len() <= PAGE_ROWS);
            if result["done"] == true || !items.is_empty() {
                return result;
            }
            assert_eq!(result["nextOffset"], target);
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn no_hit_line_or_response_cutoff_and_old_rows_are_revalidated() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("hits.txt");
        let mut data = format!("🧭 needle {}\r\n", "x".repeat(144)).repeat(501);
        data.push_str(&"x".repeat(CHUNK - 2));
        data.push_str(&"🧭needle".repeat(1_600));
        data.push_str("\nneedle");
        std::fs::write(&path, data).unwrap();
        let mut c = search(&root, "needle", Files::new());
        let mut offset = 0;
        let mut total_bytes = 0;
        let mut first = None;
        loop {
            let p = page(&mut c, &root, offset);
            assert_eq!(p["offset"], offset);
            assert_eq!(p["partial"], false);
            for row in p["items"].as_array().unwrap() {
                first.get_or_insert_with(|| row.clone());
                total_bytes += row.to_string().len();
                let (line, col) = match offset {
                    0..=500 => (offset + 1, 4),
                    501..=2100 => (502, CHUNK as u64 + 1 + (offset - 501) * 8),
                    _ => (503, 1),
                };
                assert_eq!(row["line"], line);
                assert_eq!(row["column"], col);
                assert_eq!(row["endColumn"], col + 6);
                offset += 1;
            }
            assert_eq!(p["nextOffset"], offset);
            if p["done"] == true {
                break;
            }
        }
        assert_eq!(offset, 2102);
        assert!(total_bytes > 1024 * 1024);
        let first = first.unwrap();
        assert!(confirm(&root, &c.key, &first, None, || Ok(())).unwrap());
        assert!(!confirm(&root, &new_key().unwrap(), &first, None, || Ok(())).unwrap());
        let mut forged = first.clone();
        forged["column"] = json!(17);
        assert!(!confirm(&root, &c.key, &forged, None, || Ok(())).unwrap());
        assert_eq!(page(&mut c, &root, 0)["items"][0], first);
        let jump = page(&mut c, &root, 1700);
        assert_eq!(
            jump["items"][0]["column"],
            CHUNK as u64 + 1 + (1700 - 501) * 8
        );
        assert!(c.page(&root, 0, || Err("stale".into())).is_err());
        std::fs::write(&path, "needle").unwrap();
        assert!(!confirm(&root, &c.key, &first, None, || Ok(())).unwrap());
    }

    #[test]
    fn long_regex_only_bounds_display_and_dirty_hits_stay_guarded() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("wide.txt");
        std::fs::write(&path, "not the draft").unwrap();
        let text = format!("{}\n🧭", "a".repeat(1_048_577));
        let dirty = Files::from([("wide.txt".into(), text.into())]);
        let mut c = search(&root, r"^a+|🧭|$", dirty);
        let p = page(&mut c, &root, 0);
        let hit = &p["items"][0];
        assert_eq!(hit["endColumn"], 1_048_578);
        assert_eq!(hit["matchedTruncated"], true);
        assert!(hit.to_string().len() < 4096);
        assert_eq!(hit["dirty"], true);
        assert!(!confirm(&root, &c.key, hit, None, || Ok(())).unwrap());
        assert!(
            confirm(
                &root,
                &c.key,
                hit,
                c.dirty
                    .get(&project_key(&display_path(&path)))
                    .map(AsRef::as_ref),
                || Ok(())
            )
            .unwrap()
        );
        assert!(!confirm(&root, &c.key, hit, Some("different"), || Ok(())).unwrap());
        let tail = page(&mut c, &root, 1);
        assert_eq!(tail["items"][0]["line"], 2);
        assert_eq!(tail["items"][0]["endColumn"], 3);
        let end = page(&mut c, &root, 2);
        assert_eq!(end["done"], true);
        assert_eq!(end["partial"], false);
        assert_eq!(end["emptySkipped"], true);
    }

    #[test]
    fn raw_bytes_cross_chunks_without_splitting_unicode_or_crlf() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = root.join("100%#literal.txt");
        // CR falls on the last byte of a 64 KiB chunk. The next line
        // straddles a UTF-8 scalar. The final line has no terminator.
        let first = format!("\u{feff}needle{}\r\n", " ".repeat(CHUNK - 10));
        assert_eq!(first.len(), CHUNK + 1);
        let raw = format!("{first}{}🧭needle\rneedle\r\nneedle", "x".repeat(CHUNK - 3));
        std::fs::write(&path, &raw).unwrap();
        let mut cursor = search(&root, r"^needle|needle$", Files::new());
        for (offset, column) in [1, CHUNK, 1, 1].into_iter().enumerate() {
            let result = page(&mut cursor, &root, offset as u64);
            let hit = &result["items"][0];
            assert_eq!(hit["line"], offset + 1, "{result}");
            assert_eq!(hit["column"], column, "{result}");
            assert_eq!(hit["endColumn"], column + 6);
            let index = raw.match_indices("needle").nth(offset).unwrap().0;
            assert_eq!(hit["hitByte"], index);
            assert_eq!(hit["endByte"], index + 6);
            for field in ["hitByte", "endByte"] {
                let mut changed = hit.clone();
                changed[field] = json!(index + 1);
                assert!(!confirm(&root, &cursor.key, &changed, None, || Ok(())).unwrap());
            }
            assert!(confirm(&root, &cursor.key, hit, None, || Ok(())).unwrap());
            assert!(confirm(&root, &cursor.key, hit, None, || Err(STALE.into())).is_err());
        }
        let end = page(&mut cursor, &root, 4);
        assert_eq!(end["done"], true);
        assert_eq!(end["partial"], false);
        let hit = page(&mut cursor, &root, 0)["items"][0].clone();
        let stamp = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::fs::write(&path, raw.replacen("needle", "absent", 1)).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(stamp)
            .unwrap();
        assert!(!confirm(&root, &cursor.key, &hit, None, || Ok(())).unwrap());
    }

    #[test]
    fn text_drafts_never_authorize_paths_or_fall_back_to_disk() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        for name in ["ok%23#.md", "empty.txt", "conflict.txt", "disk.java"] {
            std::fs::write(root.join(name), "disk").unwrap();
        }
        let draft = |name: &str, text: &str| TextDraft {
            path: display_path(&root.join(name)),
            text: text.into(),
        };
        let mut c = search(&root, "draft|disk", Files::new());
        c.add_drafts(
            &root,
            Files::new(),
            vec![
                display_path(&root.join("ok%23#.md")),
                display_path(&root.join("empty.txt")),
                display_path(&root.join("conflict.txt")),
                display_path(&root.join("conflict.txt")),
                display_path(&root.join("missing.txt")),
            ],
        );
        let mut hits = vec![];
        loop {
            let result = c.page(&root, hits.len() as u64, || Ok(())).unwrap();
            if let Some(path) = result["needDraft"].as_str() {
                assert!(c.supply(draft("missing.txt", "wrong")).is_err());
                let name = Path::new(path).file_name().unwrap().to_str().unwrap();
                let text = match name {
                    "ok%23#.md" => "🧭\rdraft",
                    "empty.txt" => "",
                    _ => panic!("unexpected request {path}"),
                };
                c.supply(draft(name, text)).unwrap();
                assert!(c.dirty.is_empty());
                continue;
            }
            hits.extend_from_slice(result["items"].as_array().unwrap());
            if result["done"] == true {
                assert_eq!(result["partial"], true);
                break;
            }
        }
        assert_eq!(hits.len(), 2, "{hits:?}");
        let hit = hits.iter().find(|r| r["dirty"] == true).unwrap();
        assert_eq!(hit["path"], display_path(&root.join("ok%23#.md")));
        assert_eq!(hit["line"], 2);
        assert_eq!(hit["matched"], "draft");
        assert!(
            hits.iter()
                .any(|r| r["path"] == display_path(&root.join("disk.java")) && r["dirty"] == false)
        );
    }


    #[test]
    fn multiline_literal_keeps_original_offsets_and_complete_receipts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = root.join("source.txt");
        let prefix = format!("\u{feff}{}🧭", " ".repeat(8192 - 3 - 4 - 1 - 3));
        let word = "名".repeat(2300);
        let raw = format!("尾\r\n{word}\r🧭");
        let query = format!("尾\n{word}\n🧭");
        let text = format!("{prefix}{raw} next");
        std::fs::write(&path, &text).unwrap();
        let mut c = search(&root, "test", Files::new());
        c.filters = Filters::compile(&json!({}), &query).unwrap();
        let hit = page(&mut c, &root, 0)["items"][0].clone();
        assert_eq!(hit["line"], 1, "{hit}");
        assert_eq!(hit["column"], prefix.encode_utf16().count());
        assert_eq!(hit["endLine"], 3);
        assert_eq!(hit["endColumn"], 3);
        assert_eq!(hit["hitByte"], prefix.len());
        assert_eq!(hit["endByte"], prefix.len() + raw.len());
        assert_eq!(hit["matchedTruncated"], true);
        assert!(hit.to_string().len() < 4096);
        assert!(confirm(&root, &c.key, &hit, None, || Ok(())).unwrap());
        let mut forged = hit.clone();
        forged["endLine"] = json!(4);
        assert!(!confirm(&root, &c.key, &forged, None, || Ok(())).unwrap());
        let time = path.metadata().unwrap().modified().unwrap();
        std::fs::write(&path, text.replacen("名", "错", 1)).unwrap();
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
        assert!(!confirm(&root, &c.key, &hit, None, || Ok(())).unwrap());
    }

    #[test]
    fn multiline_literal_rewinds_across_pages_and_never_reuses_an_old_draft() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = root.join("changed.txt");
        std::fs::write(&path, "disk").unwrap();
        let text = "xname\n界 name\r\n界y nAme\r界!\n".repeat(173);
        let dirty = Files::from([("changed.txt".into(), text.clone().into())]);
        let mut c = search(&root, "test", dirty);
        c.filters = Filters::compile(
            &json!({"caseSensitive":false,"wholeWord":true}),
            "NAME\n界",
        ).unwrap();
        let mut offset = 0;
        let mut first = None;
        loop {
            let p = page(&mut c, &root, offset);
            assert_eq!(p["partial"], false);
            for hit in p["items"].as_array().unwrap() {
                assert_eq!(hit["dirty"], true);
                assert_eq!(hit["line"], offset * 4 + 3);
                assert_eq!(hit["endLine"], offset * 4 + 4);
                assert_eq!(hit["endColumn"], 2);
                first.get_or_insert_with(|| hit.clone());
                offset += 1;
            }
            if p["done"] == true { break; }
        }
        assert_eq!(offset, 173);
        let row = first.unwrap();
        assert_eq!(page(&mut c, &root, 0)["items"][0], row);
        assert!(confirm(&root, &c.key, &row, Some(&text), || Ok(())).unwrap());
        assert!(!confirm(&root, &c.key, &row, Some(&text.replace("nAme", "name")), || Ok(())).unwrap());
        assert!(!confirm(&root, &new_key().unwrap(), &row, Some(&text), || Ok(())).unwrap());
        assert!(c.page(&root, 128, || Err(STALE.into())).is_err());
    }

    // A non-empty batch can end at a time slice before the next line. These
    // small fixtures require the complete answer, including every continuation.
    fn complete_hits(cursor: &mut Cursor, root: &Path, expected: usize) -> Vec<Value> {
        let mut rows = Vec::new();
        loop {
            let batch = page(cursor, root, rows.len() as u64);
            assert_eq!(batch["offset"], rows.len());
            assert_eq!(batch["partial"], false);
            rows.extend(batch["items"].as_array().unwrap().iter().cloned());
            assert!(rows.len() <= expected);
            assert_eq!(batch["nextOffset"], rows.len());
            if batch["done"] == true {
                return rows;
            }
        }
    }

    #[test]
    fn literal_switch_at_2048_utf8_bytes_keeps_exact_ranges_and_receipts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let at = format!("{}ab", "界".repeat(682));
        let after = format!("{at}c");
        std::fs::write(root.join("TextBoundary.txt"), format!("{after}\r\n{at}")).unwrap();
        for (query, bytes, expected) in [(&at, 2048, 2), (&after, 2049, 1)] {
            assert_eq!(query.len(), bytes);
            let mut cursor = search(&root, "test", Files::new());
            cursor.filters = Filters::compile(&json!({"caseSensitive":true}), query).unwrap();
            let rows = complete_hits(&mut cursor, &root, expected);
            assert_eq!(rows.len(), expected);
            for (i, hit) in rows.iter().enumerate() {
                let start = i * (after.len() + 2);
                assert_eq!(hit["hitByte"], start);
                assert_eq!(hit["endByte"], start + bytes);
                assert_eq!(hit["column"], 1);
                assert_eq!(hit["endColumn"], query.encode_utf16().count() + 1);
                assert_eq!(hit["matchedTruncated"], true);
                assert!(confirm(&root, &cursor.key, hit, None, || Ok(())).unwrap());
            }
        }
    }

    #[test]
    fn plain_long_unicode_query_uses_bounded_input_and_respects_cancellation() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let word = format!("{}终", "🧭[x]".repeat(35_000));
        let prefix = "x".repeat(CHUNK - 1);
        std::fs::write(root.join("one.txt"), format!("{prefix}{word}")).unwrap();
        let mut c = search(&root, "test", Files::new());
        c.filters = Filters::compile(&json!({}), &word).unwrap();
        let hit = page(&mut c, &root, 0)["items"][0].clone();
        assert_eq!(hit["column"], CHUNK);
        assert_eq!(hit["endLine"], 1);
        assert_eq!(hit["endColumn"], CHUNK + word.encode_utf16().count());
        assert_eq!(hit["matchedTruncated"], true);
        assert!(confirm(&root, &c.key, &hit, None, || Ok(())).unwrap());
        assert!(confirm(&root, &c.key, &hit, None, || Err(STALE.into())).is_err());
    }

    #[test]
    fn multiline_insensitive_search_uses_regex_unicode_simple_folds() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = root.join("folds.txt");
        let variants = ["ΐΰﬅKſσß", "ΐΰﬆKsςẞ", "ΐΰﬆKsςss", "ΐΰﬅkſςß"];
        let text = variants.map(|word| format!("{word}\r\nI\n")).concat()
            + "ΐΰﬅKſσß\nı\nΐΰﬅKſσß\nİ\n";
        std::fs::write(&path, &text).unwrap();
        let mut c = search(&root, "test", Files::new());
        let query = "ΐΰﬅKſσß\ni";
        c.filters = Filters::compile(&json!({"caseSensitive":false}), query).unwrap();
        let reference = RegexBuilder::new(&regex::escape(query))
            .case_insensitive(true)
            .build().unwrap();
        let expected = reference.find_iter(&text.replace("\r\n", "\n")).count();
        assert_eq!(expected, 3);
        let hits = complete_hits(&mut c, &root, expected);
        assert_eq!(hits.len(), expected);
        assert_eq!(hits[1]["matched"], "ΐΰﬆKsςẞ\r\nI");
        assert_eq!(hits[2]["line"], 7);
    }

    #[test]
    fn multiline_word_boundary_changes_invalidate_the_receipt() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = root.join("boundary.txt");
        std::fs::write(&path, "。aa\r\nbb。").unwrap();
        let mut cursor = search(&root, "test", Files::new());
        cursor.filters = Filters::compile(&json!({"wholeWord":true}), "aa\nbb").unwrap();
        let hit = page(&mut cursor, &root, 0)["items"][0].clone();
        assert_eq!(hit["hitByte"], 3);
        assert_eq!(hit["endByte"], 9);
        assert!(confirm(&root, &cursor.key, &hit, None, || Ok(())).unwrap());
        let time = path.metadata().unwrap().modified().unwrap();
        for changed in ["名aa\r\nbb。", "。aa\r\nbb名"] {
            std::fs::write(&path, changed).unwrap();
            let file = std::fs::File::options().write(true).open(&path).unwrap();
            file.set_modified(time).unwrap();
            drop(file);
            assert!(!confirm(&root, &cursor.key, &hit, None, || Ok(())).unwrap());
        }
    }

    #[test]
    fn multiline_regex_reports_the_existing_single_line_scope() {
        let flags = json!({"regex":true});
        let error = Filters::compile(&flags, "first\r\nsecond").err().unwrap();
        assert!(error.starts_with("正则表达式"));
        assert!(Filters::compile(&flags, r"first\s+second").is_ok());
    }

    #[test]
    fn text_options() {
        let line = |f: Filters| match f.pattern {
            Pattern::Line(pattern) => pattern,
            _ => panic!("expected the single-line search path"),
        };
        let basic = line(Filters::compile(&json!({}), "a.b").unwrap());
        assert!(basic.is_match("a.b"));
        assert!(!basic.is_match("A.b axb"));
        let word =
            Filters::compile(&json!({"caseSensitive":false,"wholeWord":true}), "api").unwrap();
        assert_eq!(line(word).find_iter("api API api2 _api api好").count(), 2);
        let expr =
            Filters::compile(&json!({"regex":true,"wholeWord":true}), r"api\d+|cat").unwrap();
        assert_eq!(line(expr).find_iter("api12 cat cats xapi2").count(), 2);
        assert!(Filters::compile(&json!({"regex":true}), "[").is_err());
    }
    #[test]
    fn utf16_bom_never_reports_a_complete_miss_or_hides_a_draft() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let name = "source.java";
        let text = "A😀中文\r\n尾部";
        for le in [true, false] {
            let bytes: Vec<_> = "\u{feff}"
                .encode_utf16()
                .chain(text.encode_utf16())
                .flat_map(|u| if le { u.to_le_bytes() } else { u.to_be_bytes() })
                .collect();
            std::fs::write(root.join(name), bytes).unwrap();
            for query in ["中文", "中文\n尾部"] {
                let mut c = search(&root, "中文", Files::new());
                c.filters = Filters::compile(&json!({"regex":false}), query).unwrap();
                let p = page(&mut c, &root, 0);
                assert!(
                    p["partial"] == true || p["items"].as_array().unwrap().len() == 1,
                    "UTF-16 le={le} query={query:?} page={p}"
                );
            }
            let mut dirty = Files::new();
            dirty.insert(name.to_owned(), "unsaved".into());
            let mut c = search(&root, "unsaved", dirty);
            let p = page(&mut c, &root, 0);
            assert_eq!(p["items"][0]["dirty"], true);
            assert_eq!(p["partial"], false);
        }
    }

    #[test]
    fn file_masks() {
        let f = Filters::compile(
            &json!({"includeMask":"src/**/Api?.java,*.ts","excludeMask":"**/test/**;*.d.ts"}),
            "text",
        )
        .unwrap();
        for path in ["src/Api1.java", "src/lib/Api2.java", "main.TS"] {
            assert!(f.accepts(path))
        }
        for path in [
            "src/Api.java",
            "src/test/Api2.java",
            "main.d.ts",
            "test/a.ts",
            "a.rs",
        ] {
            assert!(!f.accepts(path))
        }
        assert!(masks(&json!("../*.java")).is_err());
    }
}
