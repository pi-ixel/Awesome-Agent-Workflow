use super::{Failure, Limits, Result, guarded};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};
use zip::ZipArchive;

struct Reader<'a> {
    file: &'a mut File,
    current: &'a dyn Fn() -> bool,
}
impl Read for Reader<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if !(self.current)() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.file.read(out)
    }
}
impl Seek for Reader<'_> {
    fn seek(&mut self, at: SeekFrom) -> io::Result<u64> {
        if !(self.current)() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.file.seek(at)
    }
}

// ZipArchive can collapse duplicate names. Compare with the directory count
// before trusting indexed lookup. Unsupported ZIP64/multi-disk layouts fail closed.
fn entry_count(reader: &mut Reader<'_>, size: u64) -> Result<usize> {
    const END: usize = 22;
    let tail = size.min((END + usize::from(u16::MAX)) as u64) as usize;
    reader
        .seek(SeekFrom::End(-(tail as i64)))
        .map_err(|_| Failure::InvalidArchive)?;
    let mut bytes = vec![0; tail];
    reader
        .read_exact(&mut bytes)
        .map_err(|_| Failure::InvalidArchive)?;
    let mut ends = bytes.windows(END).enumerate().filter(|(at, h)| {
        h.starts_with(b"PK\x05\x06")
            && *at + END + usize::from(u16::from_le_bytes([h[20], h[21]])) == tail
    });
    let (_, end) = ends.next().ok_or(Failure::InvalidArchive)?;
    let count = u16::from_le_bytes([end[10], end[11]]);
    if ends.next().is_some()
        || end[4..8] != [0; 4]
        || end[8..10] != end[10..12]
        || count == u16::MAX
    {
        return Err(Failure::InvalidArchive);
    }
    Ok(count.into())
}

fn extract(mut reader: Reader<'_>, size: u64, target: &str, limit: usize) -> Result<String> {
    let current = reader.current;
    let count = entry_count(&mut reader, size)?;
    reader.rewind().map_err(|_| Failure::InvalidArchive)?;
    let mut zip = ZipArchive::new(reader).map_err(|_| Failure::InvalidArchive)?;
    if zip.len() != count {
        return Err(Failure::InvalidArchive);
    }
    let mut found = false;
    for name in zip.file_names() {
        if !current() {
            return Err(Failure::Stale);
        }
        let name = name.map_err(|_| Failure::InvalidArchive)?;
        if name.eq_ignore_ascii_case(target) {
            if found || name != target {
                return Err(Failure::InvalidArchive);
            }
            found = true;
        }
    }
    if !found {
        return Err(Failure::Missing);
    }
    let mut entry = zip.by_name(target).map_err(|_| Failure::InvalidArchive)?;
    if !entry.is_file()
        || entry.is_symlink()
        || entry.encrypted()
        || entry.name_raw() != target.as_bytes()
    {
        return Err(Failure::InvalidArchive);
    }
    if entry.size() > limit as u64 {
        return Err(Failure::Budget);
    }
    let mut data = Vec::new();
    let mut chunk = [0; 32 * 1024];
    loop {
        if !current() {
            return Err(Failure::Stale);
        }
        let n = entry
            .read(&mut chunk)
            .map_err(|_| Failure::InvalidArchive)?;
        if n == 0 {
            break;
        }
        if n > limit - data.len() {
            return Err(Failure::Budget);
        }
        data.try_reserve_exact(n).map_err(|_| Failure::Budget)?;
        data.extend_from_slice(&chunk[..n]);
    }
    if data.len() as u64 != entry.size() || data.contains(&0) {
        return Err(Failure::InvalidArchive);
    }
    String::from_utf8(data).map_err(|_| Failure::InvalidArchive)
}

pub(super) fn read(
    path: &Path,
    target: &str,
    limits: Limits,
    expected: Option<&guarded::Identity>,
    current: &dyn Fn() -> bool,
) -> Result<(guarded::Identity, String)> {
    let (mut file, identity) = guarded::open(path)?;
    if expected.is_some_and(|old| old != &identity) || !current() {
        return Err(Failure::Stale);
    }
    if identity.size > limits.archive_bytes {
        return Err(Failure::Budget);
    }
    let result = extract(
        Reader {
            file: &mut file,
            current,
        },
        identity.size,
        target,
        limits.entry_bytes,
    );
    if !current() {
        return Err(Failure::Stale);
    }
    let text = result?;
    if guarded::identify(&file)? != identity || guarded::open(path)?.1 != identity || !current() {
        return Err(Failure::Stale);
    }
    Ok((identity, text))
}
