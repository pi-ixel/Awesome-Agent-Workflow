//! Long and multiline literals use a streaming prefix automaton. The rolling
//! window holds at most one query's logical characters, never an entire file.
use super::*;
use std::collections::VecDeque;

const MEMORY: &str = "全文搜索可用内存不足，请释放资源后重试";
// NUL is excluded from text inputs. Keep CRLF as one logical scalar so an
// original byte range can be recovered without a per-file offset table.
const PAIR: char = '\0';
fn raw(unit: char, scratch: &mut [u8; 4]) -> &str {
    if unit == PAIR { "\r\n" } else { unit.encode_utf8(scratch) }
}

// Only classes present in this query can participate in the prefix automaton.
// Use the exact same Unicode simple folds as the single-line regex engine.
// Compile each distinct query scalar once. Scanning the haystack never builds
// a class, and ASCII uses a direct table lookup.
struct Fold {
    ascii: [char; 128],
    aliases: std::collections::HashMap<char, char>,
}

impl Fold {
    fn new(query: &str) -> Result<Self> {
        use regex_syntax::hir::{ClassUnicode, ClassUnicodeRange};
        let mut seen = Vec::<u64>::new();
        let mut aliases = std::collections::HashMap::new();
        for c in query.chars() {
            let index = c as usize / 64;
            let bit = 1_u64 << (c as usize % 64);
            if index >= seen.len() {
                seen.resize(index + 1, 0);
            }
            if seen[index] & bit != 0 {
                continue;
            }
            seen[index] |= bit;
            let mut class = ClassUnicode::new([ClassUnicodeRange::new(c, c)]);
            class.try_case_fold_simple().map_err(|_| "全文搜索无法使用 Unicode 大小写规则")?;
            let first = class.ranges().first().ok_or(STALE)?.start();
            for range in class.iter() {
                for alias in range.start()..=range.end() {
                    if alias != first {
                        aliases.insert(alias, first);
                    }
                }
            }
        }
        let ascii = std::array::from_fn(|i| {
            let c = char::from(i as u8);
            aliases.get(&c).copied().unwrap_or(c)
        });
        Ok(Self { ascii, aliases })
    }
}

fn normalize(unit: char, fold: Option<&Fold>) -> char {
    if matches!(unit, PAIR | '\r' | '\n') {
        return '\n';
    }
    match fold {
        None => unit,
        Some(f) if unit.is_ascii() => f.ascii[unit as usize],
        Some(f) => f.aliases.get(&unit).copied().unwrap_or(unit),
    }
}

pub(super) struct Literal {
    needle: Vec<char>,
    fallback: Vec<usize>,
    word: Option<Regex>,
    fold: Option<Box<Fold>>,
    _lease: hyper_lsp_core::Lease,
}

impl Literal {
    pub(super) fn new(input: &Value, query: &str) -> Result<Self> {
        if query.contains('\0') || query.is_empty() {
            return Err("全文搜索不支持空字串或二进制字符".into());
        }
        let count = query.chars().count();
        // One prefix table and one rolling window for the active stream.
        let bytes = count.saturating_mul(2 * size_of::<char>() + size_of::<usize>());
        let lease = BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000)))
            .reserve(bytes).map_err(|_| MEMORY)?;
        let fold = if input["caseSensitive"] == false {
            let rules = Fold::new(query)?;
            (!rules.aliases.is_empty()).then(|| Box::new(rules))
        } else {
            None
        };
        let mut needle = Vec::new();
        let mut fallback = Vec::new();
        needle.try_reserve_exact(count).map_err(|_| MEMORY)?;
        fallback.try_reserve_exact(count).map_err(|_| MEMORY)?;
        let mut chars = query.chars().peekable();
        let mut matched = 0;
        while let Some(c) = chars.next() {
            if c == '\r' {
                chars.next_if_eq(&'\n');
            }
            let c = normalize(c, fold.as_deref());
            while matched > 0 && needle[matched] != c {
                matched = fallback[matched - 1];
            }
            if needle.get(matched) == Some(&c) {
                matched += 1;
            }
            fallback.push(matched);
            needle.push(c);
        }
        let word = if input["wholeWord"] == true {
            Some(Regex::new(r"\w").map_err(|_| STALE)?)
        } else {
            None
        };
        Ok(Self { needle, fallback, word, fold, _lease: lease })
    }

    fn word(&self, c: Option<char>) -> bool {
        self.word.as_ref().is_some_and(|pattern| {
            c.is_some_and(|c| pattern.is_match(raw(c, &mut [0; 4])))
        })
    }
}

#[derive(Default)]
struct Position {
    line: u64,
    column: u64,
    byte: u64,
}

impl Position {
    fn push(&mut self, c: char) {
        self.byte += if c == PAIR { 2 } else { c.len_utf8() as u64 };
        if matches!(c, PAIR | '\r' | '\n') {
            self.line += 1;
            self.column = 0;
        } else {
            self.column += c.len_utf16() as u64;
        }
    }
}

#[derive(Default)]
pub(super) struct Scanner {
    begin: Position,
    end: Position,
    left: Option<char>,
    ring: VecDeque<char>,
    matched: usize,
    block: String,
    tail: Vec<u8>,
    at: usize,
    eof: bool,
}

pub(super) enum Step {
    More,
    Hit(Value),
    Done,
}

impl Scanner {
    // Keep a split code point or last CR until the next read, including when
    // the time slice ends exactly at this boundary.
    fn refill(&mut self, reader: &mut Reader, disk: bool) -> std::io::Result<()> {
        let mut bytes = std::mem::take(&mut self.block).into_bytes();
        bytes.clear();
        bytes.append(&mut self.tail);
        let data = reader.fill_buf()?;
        let n = data.len().min(CHUNK);
        self.eof = n == 0;
        bytes.extend_from_slice(&data[..n]);
        reader.consume(n);
        if bytes.contains(&0) && self.end.byte == 0 {
            self.block.clear();
            self.at = 0;
            self.eof = true;
            return Ok(());
        }
        if bytes.contains(&0) {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        let mut valid = match std::str::from_utf8(&bytes) {
            Ok(_) => bytes.len(),
            Err(err) if !self.eof && err.error_len().is_none() => err.valid_up_to(),
            Err(_) => return Err(std::io::ErrorKind::InvalidData.into()),
        };
        if !self.eof && bytes[..valid].last() == Some(&b'\r') {
            valid -= 1;
        }
        self.tail.extend_from_slice(&bytes[valid..]);
        bytes.truncate(valid);
        self.block = String::from_utf8(bytes).map_err(|_| std::io::ErrorKind::InvalidData)?;
        self.at = 0;
        if disk && self.end.byte == 0 && self.block.starts_with('\u{feff}') {
            self.at = 3;
            self.begin.byte = 3;
            self.end.byte = 3;
        }
        Ok(())
    }

    pub(super) fn next(
        &mut self,
        needle: &Literal,
        reader: &mut Reader,
        path: &Path,
        stamp: Stamp,
        key: &hmac::Key,
        check: &impl Fn() -> Result<()>,
        partial: &mut bool,
    ) -> Result<Step> {
        if self.at == self.block.len() && !self.eof {
            if self.refill(reader, stamp.is_some()).is_err() {
                if !*partial{eprintln!("PARTLITERAL {:?}",path);} *partial = true;
                return Ok(Step::Done);
            }
            if self.at == self.block.len() && !self.eof {
                return Ok(Step::More);
            }
        }
        let size = needle.needle.len();
        if self.ring.capacity() < size {
            self.ring.try_reserve_exact(size).map_err(|_| MEMORY)?;
        }
        while self.at < self.block.len() || self.eof {
            let next = self.block[self.at..].chars().next();
            if self.matched == size {
                if !needle.word(self.left) && !needle.word(next) {
                    self.matched = 0;
                    return self.hit(path, stamp, key, needle.word.is_some(), next, check).map(Step::Hit);
                }
                self.matched = needle.fallback[size - 1];
            }
            let Some(mut c) = next else { return Ok(Step::Done) };
            self.at += c.len_utf8();
            if c == '\r' && self.block.as_bytes().get(self.at) == Some(&b'\n') {
                self.at += 1;
                c = PAIR;
            }
            if self.ring.len() == size {
                let old = self.ring.pop_front().ok_or(STALE)?;
                self.left = Some(old);
                self.begin.push(old);
            }
            self.end.push(c);
            self.ring.push_back(c);
            let c = normalize(c, needle.fold.as_deref());
            while self.matched > 0 && needle.needle[self.matched] != c {
                self.matched = needle.fallback[self.matched - 1];
            }
            if needle.needle[self.matched] == c {
                self.matched += 1;
            }
        }
        Ok(Step::More)
    }

    fn hit(
        &self,
        path: &Path,
        version: Stamp,
        key: &hmac::Key,
        word: bool,
        next: Option<char>,
        check: &impl Fn() -> Result<()>,
    ) -> Result<Value> {
        // A whole-word result depends on both neighbours even when the bytes
        // and timestamp of the match itself have not changed. Do not expand
        // the displayed selection or include these neighbours in its snippet.
        let mut hash = digest::Context::new(&digest::SHA256);
        let mut proof_start = self.begin.byte;
        let mut proof_end = self.end.byte;
        if let Some(left) = self.left.filter(|_| word) {
            let mut scratch = [0; 4];
            let neighbour = raw(left, &mut scratch);
            proof_start = proof_start.checked_sub(neighbour.len() as u64).ok_or(STALE)?;
            hash.update(neighbour.as_bytes());
        }
        let mut snippet = String::new();
        let mut truncated = false;
        let mut block = Vec::with_capacity(8192);
        for &c in &self.ring {
            let mut scratch = [0; 4];
            let unit = raw(c, &mut scratch);
            if block.len() + unit.len() > 8192 {
                check()?;
                hash.update(&block);
                block.clear();
            }
            block.extend_from_slice(unit.as_bytes());
            truncated |= snippet.len() + unit.len() > 256;
            if !truncated {
                snippet.push_str(unit);
            }
        }
        hash.update(&block);
        if let Some(right) = next.filter(|_| word) {
            let mut scratch = [0; 4];
            let neighbour = raw(right, &mut scratch);
            proof_end = proof_end.checked_add(neighbour.len() as u64).ok_or(STALE)?;
            hash.update(neighbour.as_bytes());
        }
        let hash = BASE64.encode(hash.finish());
        let evidence = BASE64.encode(serde_json::to_vec(&(
            proof_start, proof_end - proof_start, version, hash,
        )).map_err(|_| STALE)?);
        let mut row = json!({
            "path":display_path(path), "dirty":version.is_none(),
            "line":self.begin.line + 1, "column":self.begin.column + 1,
            "endLine":self.end.line + 1, "endColumn":self.end.column + 1,
            "hitByte":self.begin.byte, "endByte":self.end.byte,
            "matched":snippet, "matchedTruncated":truncated, "snippet":snippet, "snippetOffset":0
        });
        sign(&mut row, key, &evidence)?;
        Ok(row)
    }
}
