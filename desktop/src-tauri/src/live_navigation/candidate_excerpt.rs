//! Retain at most 21 clipped lines while verifying the existing navigation proof.
pub(crate) struct Excerpt {
    target: usize,
    at: usize,
    line: usize,
    column: usize,
    anchor: Option<usize>,
    text: String,
    carry: Vec<u8>,
}

impl Excerpt {
    pub(crate) fn new(target: usize, at: usize) -> Self {
        Self {
            target,
            at,
            line: 0,
            column: 0,
            anchor: None,
            text: String::new(),
            carry: Vec::new(),
        }
    }

    pub(crate) fn feed(&mut self, bytes: &[u8]) -> Result<(), ()> {
        for block in bytes.chunks(8192) {
            let mut buf = std::mem::take(&mut self.carry);
            buf.extend_from_slice(block);
            let (valid, remaining) = match std::str::from_utf8(&buf) {
                Ok(text) => (text, &[][..]),
                Err(error) if error.error_len().is_none() => {
                    let (head, tail) = buf.split_at(error.valid_up_to());
                    (std::str::from_utf8(head).map_err(|_| ())?, tail)
                }
                Err(_) => return Err(()),
            };
            if valid.contains('\0') {
                return Err(());
            }
            if self.line <= self.target.saturating_add(10) {
                self.consume(valid);
            }
            let trailing = remaining.len();
            buf.drain(..buf.len() - trailing);
            self.carry = buf;
        }
        Ok(())
    }

    fn consume(&mut self, text: &str) {
        for ch in text.chars() {
            let focus = self.line == self.target;
            let left = if focus {
                self.at.saturating_sub(160)
            } else {
                0
            };
            if focus && self.column == self.at {
                self.anchor = Some(self.at - left);
            }
            if ch == '\n' {
                if self.line >= self.target.saturating_add(10) {
                    self.line += 1;
                    break;
                }
                if self.line >= self.target.saturating_sub(10) {
                    self.text.push(ch);
                }
                self.line += 1;
                self.column = 0;
                continue;
            }
            let width = ch.len_utf16();
            if self.line >= self.target.saturating_sub(10)
                && self.column.saturating_add(width) > left
                && self.column < left.saturating_add(512)
            {
                if self.column < left {
                    self.text.push(' ');
                } else if ch != '\r' {
                    self.text.push(ch);
                }
            }
            self.column += width;
        }
    }

    pub(crate) fn finish(self) -> Result<(String, usize, usize), ()> {
        if !self.carry.is_empty() {
            return Err(());
        }
        Ok((
            self.text,
            self.target.saturating_sub(10),
            self.anchor.ok_or(())?,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shallow_and_deep_windows_match_across_utf8_and_crlf_boundaries() {
        for n in [2, 30000] {
            let source = format!(
                "{}{}😀目标()\r\n{}",
                "previous\r\n".repeat(n),
                "x".repeat(300000),
                "after\n".repeat(45)
            );
            let mut excerpt = Excerpt::new(n, 300002);
            for chunk in source.as_bytes().chunks(8191) {
                excerpt.feed(chunk).unwrap();
            }
            let (text, first, column) = excerpt.finish().unwrap();
            let line = text.lines().nth(n - first).unwrap();
            assert_eq!(
                &line.encode_utf16().skip(column).take(2).collect::<Vec<_>>(),
                &"目标".encode_utf16().collect::<Vec<_>>()
            );
            assert!(text.lines().count() <= 21 && text.len() < 22000);
            assert!(text.contains("after"));
        }
    }

    #[test]
    fn invalid_encoding_and_wrong_positions_never_produce_a_preview() {
        let mut excerpt = Excerpt::new(0, 0);
        assert!(excerpt.feed(&[0xff]).is_err());
        let mut excerpt = Excerpt::new(0, 1);
        excerpt.feed("😀".as_bytes()).unwrap();
        assert!(excerpt.finish().is_err());
        let mut excerpt = Excerpt::new(9, 0);
        excerpt.feed(b"short").unwrap();
        assert!(excerpt.finish().is_err());
    }
}
