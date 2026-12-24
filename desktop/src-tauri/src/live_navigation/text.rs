use super::*;
use regex::{Regex, RegexBuilder};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};

type Stamp = Option<(u64, std::time::SystemTime)>;
struct Filters {
    pattern: Regex,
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
            pattern,
            include: masks(&input["includeMask"])?,
            omit: masks(&input["excludeMask"])?,
        })
    }
    fn accepts(&self, path: &str) -> bool {
        self.include.as_ref().is_none_or(|m| m.is_match(path))
            && !self.omit.as_ref().is_some_and(|m| m.is_match(path))
    }
}
type Reader = Box<dyn BufRead + Send>;
struct Stream {
    path: PathBuf,
    reader: Reader,
    line: u64,
    stamp: Option<(u64, std::time::SystemTime)>,
    skip: bool,
}
pub(super) struct Cursor {
    id: String,
    seq: u64,
    epoch: u64,
    index: Arc<Search>,
    at: usize,
    dirty: Files,
    stream: Option<Stream>,
    filters: Filters,
    pending: VecDeque<(Value, Stamp)>,
    hit_bytes: usize,
    lines: usize,
    empty_skipped: bool,
    exhausted: bool,
    folder: String,
    exclude: String,
    extensions: Vec<String>,
    partial: bool,
    hits: Vec<(Value, Option<(u64, std::time::SystemTime)>)>,
}
fn stamp(path: &Path) -> Option<(u64, std::time::SystemTime)> {
    if path.canonicalize().ok()? != path {
        return None;
    }
    let m = path.metadata().ok()?;
    if !m.is_file() {
        return None;
    }
    Some((m.len(), m.modified().ok()?))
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
impl Scope {
    pub(super) fn text_query(&self, seq: u64, input: Value, windows: &Windows) -> Result<Value> {
        self.verify()?;
        let id = string(&input, "id")?;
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
            let query = string(&input, "query")?.to_owned();
            if query.len() > 2048 || query.contains(['\r', '\n']) {
                return Err("仅支持单行文本".into());
            }
            let filters = Filters::compile(&input, &query)?;
            let dirty = windows.overlays(&self.root, &self.key, true)?;
            *slot = Some(Cursor {
                id: id.into(),
                seq,
                epoch,
                index: self.index(),
                at: 0,
                dirty,
                stream: None,
                filters,
                pending: VecDeque::new(),
                hit_bytes: 0,
                lines: 0,
                empty_skipped: false,
                exhausted: false,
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
                hits: vec![],
            });
        }
        let c = slot
            .as_mut()
            .filter(|c| c.id == id && c.seq == seq)
            .ok_or(STALE)?;
        self.check(seq, c.epoch)?;
        if input["op"] == "textConfirm" {
            let (_, version) = c
                .hits
                .iter()
                .find(|(row, _)| row == &input["row"])
                .ok_or(STALE)?;
            let path = Path::new(string(&input["row"], "path")?);
            let target = self.root.join(
                path.strip_prefix(display_path(&self.root))
                    .map_err(|_| STALE)?,
            );
            let valid = version.is_some() && stamp(&target) == *version;
            self.check(seq, c.epoch)?;
            return Ok(json!(valid));
        }
        let start = Instant::now();
        let mut done = false;
        let mut buf = Vec::new();
        let mut rows = vec![];
        while start.elapsed() < Duration::from_millis(32) && rows.len() < 32 {
            self.check(seq, c.epoch)?;
            if let Some((row, stamp)) = c.pending.pop_front() {
                c.hits.push((row.clone(), stamp));
                rows.push(row);
                continue;
            }
            if c.exhausted {
                done = true;
                c.stream = None;
                break;
            }
            if c.stream.is_none() {
                let (path, end, warning) = c.index.next_file(&mut c.at)?;
                let Some(name) = path else {
                    done = end;
                    c.partial |= warning || !c.dirty.is_empty();
                    break;
                };
                if !name.starts_with(&c.folder)
                    || !c.filters.accepts(&name)
                    || (!c.exclude.is_empty() && name.starts_with(&c.exclude))
                    || (!c.extensions.is_empty()
                        && !c
                            .extensions
                            .iter()
                            .any(|ext| name.to_ascii_lowercase().ends_with(&format!(".{ext}"))))
                {
                    c.dirty.remove(&name);
                    continue;
                }
                let path = self.root.join(&name);
                let (reader, version): (Reader, _) = if let Some(draft) = c.dirty.remove(&name) {
                    (
                        Box::new(std::io::Cursor::new(draft.as_bytes().to_vec())),
                        None,
                    )
                } else {
                    let Some(v) = stamp(&path) else {
                        c.partial = true;
                        continue;
                    };
                    let Ok(file) = std::fs::File::open(&path) else {
                        c.partial = true;
                        continue;
                    };
                    (Box::new(BufReader::new(file)), Some(v))
                };
                c.stream = Some(Stream {
                    path,
                    reader,
                    line: 0,
                    stamp: version,
                    skip: false,
                })
            }
            let f = c.stream.as_mut().unwrap();
            buf.clear();
            match (&mut f.reader).take(65536).read_until(b'\n', &mut buf) {
                Ok(0) => {
                    c.stream = None;
                    continue;
                }
                Err(_) => {
                    c.partial = true;
                    c.stream = None;
                    continue;
                }
                _ => {}
            }
            if buf.contains(&0) {
                c.stream = None;
                continue;
            }
            if buf.len() == 65536 && !buf.ends_with(b"\n") {
                c.partial = true;
                f.skip = true;
                continue;
            }
            f.line += 1;
            if std::mem::take(&mut f.skip) {
                continue;
            }
            let Ok(line) = std::str::from_utf8(&buf) else {
                c.partial = true;
                continue;
            };
            let line = line.trim_end_matches(['\n', '\r']);
            let mut last = 0;
            let mut units = 0;
            for m in c.filters.pattern.find_iter(line) {
                self.check(seq, c.epoch)?;
                if m.is_empty() {
                    c.empty_skipped = true;
                    continue;
                }
                let i = m.start();
                units += line[last..i].encode_utf16().count();
                let col = units + 1;
                units += m.as_str().encode_utf16().count();
                last = m.end();
                let a = line.ceil_char_boundary(i.saturating_sub(90));
                let b = line.floor_char_boundary((last + 120).min(line.len()));
                // 仅传送有界的命中片段，正则文本长度不等于命中长度。
                let row = json!({"path":display_path(&f.path),"line":f.line,"column":col,"endColumn":units+1,
                    "matched":m.as_str(),"snippet":&line[a..b],"snippetOffset":line[a..i].encode_utf16().count(),"dirty":f.stamp.is_none()});
                c.hit_bytes += row.to_string().len();
                if c.hit_bytes > 1024 * 1024 || c.hits.len() + c.pending.len() >= 1500 {
                    c.partial = true;
                    c.exhausted = true;
                    break;
                }
                c.pending.push_back((row, f.stamp));
            }
            if !c.pending.is_empty() {
                c.lines += 1;
                if c.lines >= 500 {
                    c.partial = true;
                    c.exhausted = true;
                }
            }
        }
        self.verify()?;
        self.check(seq, c.epoch)?;
        Ok(json!({"items":rows,"done":done,"partial":c.partial,"emptySkipped":c.empty_skipped}))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_options() {
        let basic = Filters::compile(&json!({}), "a.b").unwrap();
        assert!(basic.pattern.is_match("a.b"));
        assert!(!basic.pattern.is_match("A.b axb"));
        let word =
            Filters::compile(&json!({"caseSensitive":false,"wholeWord":true}), "api").unwrap();
        assert_eq!(word.pattern.find_iter("api API api2 _api api好").count(), 2);
        let expr =
            Filters::compile(&json!({"regex":true,"wholeWord":true}), r"api\d+|cat").unwrap();
        assert_eq!(expr.pattern.find_iter("api12 cat cats xapi2").count(), 2);
        assert!(Filters::compile(&json!({"regex":true}), "[").is_err());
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
