//! Search through the same strict decoding window as the segmented editor.
//! Only the two current blocks are retained. Hits are in ascending order.
use super::*;
use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE};
use std::fs::File;
use std::io::{self, ErrorKind::InvalidData};

const WINDOW: usize = 8192 + 128;

pub(super) enum Reader {
    Bytes(Box<dyn BufRead + Send>),
    Encoded(Box<Encoded>),
}

pub(super) struct Encoded {
    scan: Block,
    offsets: Block,
    hash: digest::Context,
    stamp: Stamp,
}

struct Block {
    file: BufReader<File>,
    codec: &'static Encoding,
    raw: Vec<u8>,
    text: String,
    at: usize,
    before: u64,
    raw_at: usize,
    raw_before: u64,
    used: usize,
    size: u64,
}

impl Block {
    fn new(file: BufReader<File>, codec: &'static Encoding, size: u64) -> Self {
        Self {
            file,
            codec,
            size,
            raw: Vec::with_capacity(WINDOW),
            text: String::new(),
            at: 0,
            before: 0,
            raw_at: 0,
            raw_before: 0,
            used: 0,
        }
    }

    // Count actual source bytes, never re-encode a decoded GB18030 scalar.
    fn width(&self, at: usize) -> usize {
        let b = &self.raw[at..];
        if self.codec == GB18030 {
            if b[0] <= 0x80 {
                1
            } else if b.get(1).is_some_and(u8::is_ascii_digit) {
                4
            } else {
                2
            }
        } else {
            let high = usize::from(self.codec == UTF_16LE);
            if matches!(b.get(high).copied(), Some(0xd8..=0xdb)) {
                4
            } else {
                2
            }
        }
    }

    fn advance(&mut self) -> io::Result<bool> {
        self.before += self.text.len() as u64;
        self.raw_before += self.used as u64;
        self.raw.drain(..self.used);
        self.text.clear();
        self.at = 0;
        self.raw_at = 0;
        self.used = 0;
        let len = (self.size - self.raw_before).min(WINDOW as u64) as usize;
        if len == 0 {
            return Ok(false);
        }
        let carry = self.raw.len();
        self.raw.resize(len, 0);
        self.file.read_exact(&mut self.raw[carry..])?;
        while self.used < len {
            let width = self.width(self.used);
            if self.used + width > len {
                break;
            }
            self.used += width;
        }
        if self.used == 0 || (self.used < len && self.raw_before + len as u64 == self.size) {
            return Err(InvalidData.into());
        }
        self.text = self
            .codec
            .decode_without_bom_handling_and_without_replacement(&self.raw[..self.used])
            .ok_or(InvalidData)?
            .into_owned();
        if self.text.contains('\0') {
            return Err(InvalidData.into());
        }
        Ok(true)
    }

    fn byte(&mut self, position: u64, check: &impl Fn() -> Result<()>) -> Result<u64> {
        while position > self.before + self.text.len() as u64 {
            check()?;
            if !self.advance().map_err(|_| STALE)? {
                return Err(STALE.into());
            }
        }
        let to = position.checked_sub(self.before).ok_or(STALE)? as usize;
        for _ in self.text.get(self.at..to).ok_or(STALE)?.chars() {
            if self.raw_at >= self.used {
                return Err(STALE.into());
            }
            self.raw_at += self.width(self.raw_at);
        }
        self.at = to;
        Ok(self.raw_before + self.raw_at as u64)
    }
}

impl Reader {
    pub(super) fn disk(
        path: &Path,
        file: File,
        version: (u64, std::time::SystemTime),
    ) -> Option<Self> {
        let mut file = BufReader::with_capacity(WINDOW, file);
        let bytes = file.fill_buf().ok()?;
        let codec = if bytes.starts_with(&[0xff, 0xfe]) {
            UTF_16LE
        } else if bytes.starts_with(&[0xfe, 0xff]) {
            UTF_16BE
        } else if !bytes.contains(&0)
            && std::str::from_utf8(bytes)
                .is_err_and(|e| e.error_len().is_some() || bytes.len() as u64 == version.0)
        {
            GB18030
        } else {
            return Some(Self::Bytes(Box::new(file)));
        };
        // A separate forward-only cursor maps just the returned ranges. The
        // digest comes from the original scan, including BOM and neighbours.
        let offsets = File::open(path).ok()?;
        if stamp(path) != Some(version) {
            return None;
        }
        Some(Self::Encoded(Box::new(Encoded {
            scan: Block::new(file, codec, version.0),
            offsets: Block::new(BufReader::new(offsets), codec, version.0),
            stamp: Some(version),
            hash: digest::Context::new(&digest::SHA256),
        })))
    }

    pub(super) fn fill_buf(&mut self) -> io::Result<&[u8]> {
        match self {
            Self::Bytes(reader) => reader.fill_buf(),
            Self::Encoded(e) => {
                let s = &mut e.scan;
                if s.at == s.text.len() && s.advance()? {
                    e.hash.update(&s.raw[..s.used]);
                }
                Ok(&s.text.as_bytes()[s.at..])
            }
        }
    }

    pub(super) fn consume(&mut self, n: usize) {
        match self {
            Self::Bytes(reader) => reader.consume(n),
            Self::Encoded(e) => e.scan.at += n,
        }
    }

    pub(super) fn locate(
        &mut self,
        mut row: Value,
        key: &hmac::Key,
        check: &impl Fn() -> Result<()>,
    ) -> Result<Value> {
        let Self::Encoded(e) = self else {
            return Ok(row);
        };
        for field in ["hitByte", "endByte"] {
            let decoded = row[field].as_u64().ok_or(STALE)?;
            row[field] = json!(e.offsets.byte(decoded, check)?);
        }
        let end = e.scan.raw_before + e.scan.used as u64;
        if row["endByte"].as_u64().ok_or(STALE)? > end {
            return Err(STALE.into());
        }
        row["encoding"] = json!(e.scan.codec.name().to_ascii_lowercase());
        let hash = BASE64.encode(e.hash.clone().finish());
        let evidence =
            BASE64.encode(serde_json::to_vec(&(0u64, end, e.stamp, hash)).map_err(|_| STALE)?);
        sign(&mut row, key, &evidence)?;
        Ok(row)
    }
}
