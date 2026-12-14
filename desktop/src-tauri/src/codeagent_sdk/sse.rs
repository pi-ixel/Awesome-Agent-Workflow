//! SSE 按原始字节切行，避免一个 UTF-8 字符或 CRLF 被拆到两个 HTTP 数据块。
use serde_json::Value;

const MAX_EVENT: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Decoder {
    line: Vec<u8>,
    data: Vec<u8>,
    cr: bool,
    started: bool,
}

impl Decoder {
    pub fn feed(
        &mut self,
        bytes: &[u8],
        mut emit: impl FnMut(Value) -> Result<(), ()>,
    ) -> Result<(), ()> {
        for &byte in bytes {
            let skipped = self.cr && byte == b'\n';
            self.cr = byte == b'\r';
            if skipped {
                continue;
            }
            if !matches!(byte, b'\r' | b'\n') {
                if self.line.len() + self.data.len() >= MAX_EVENT {
                    return Err(());
                }
                self.line.push(byte);
                continue;
            }
            let mut line = self.line.as_slice();
            if !self.started {
                self.started = true;
                line = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(line);
            }
            if line.is_empty() {
                if !self.data.is_empty() {
                    let value: Value = serde_json::from_slice(&self.data).map_err(|_| ())?;
                    self.data.clear();
                    if !value.is_object() {
                        return Err(());
                    }
                    emit(value)?;
                }
            } else if let Some(data) = line.strip_prefix(b"data:") {
                self.data
                    .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                self.data.push(b'\n');
            }
            self.line.clear();
        }
        Ok(())
    }
}
