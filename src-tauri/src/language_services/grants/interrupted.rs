//! Only recover a complete, identifiable Windows ledger interrupted between the
//! two writes in finish(). Bare {}, partial JSON, unknown bytes, missing markers
//! and a different prior backup all require manual inspection. Never rotate,
//! overwrite or delete the single bounded backup, even on archive I/O failure.
use super::{File, Path, invalid, io};
#[cfg(windows)]
use super::{BTreeMap, Ledger, Read, Value, Write};

pub(super) fn open(path: &Path, options: &mut std::fs::OpenOptions) -> io::Result<File> {
    if path.is_symlink() {
        return Err(invalid());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ};
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).share_mode(FILE_SHARE_READ);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the borrowed file owns a live handle and info is writable.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || info.nNumberOfLinks != 1
        {
            return Err(invalid());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata()?.nlink() != 1 {
            return Err(invalid());
        }
    }
    Ok(file)
}

#[cfg(windows)]
fn hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

#[cfg(windows)]
fn recognized(home: &Path, raw: &str) -> io::Result<()> {
    let (payload, suffix) = raw.split_once('\n').unwrap_or((raw, ""));
    let records: BTreeMap<String, Value> = serde_json::from_str(payload).map_err(|_| invalid())?;
    if payload.len() > 1_048_560 || suffix == "clean-v1" || !"clean-v1".starts_with(suffix) || records.is_empty()
        || serde_json::to_string(&records).map_err(|_| invalid())? != payload
    {
        return Err(invalid());
    }
    let mut seen = std::collections::BTreeSet::new();
    for (project, entry) in &records {
        let generation = entry["generation"].as_str().ok_or_else(invalid)?;
        let identity = entry["identity"].as_array().ok_or_else(invalid)?;
        if entry.as_object().map(|m| m.len()) != Some(2) || identity.len() != 3
            || project.starts_with("//aaw-remote/") || project.contains('\0')
            || !Path::new(project).is_absolute() || super::key(project) != *project
            || !identity[0].as_str().is_some_and(|s| Path::new(s).is_absolute() && !s.contains('\0'))
            || !identity[1].as_str().is_some_and(|s| hex(s, 40) && &s[8..24] != "0000000000000000")
            || !(identity[2].is_null() || identity[2].is_object())
            || !hex(generation, 32) || generation.as_bytes()[12] != b'4'
            || !matches!(generation.as_bytes()[16], b'8' | b'9' | b'a' | b'b')
            || !seen.insert(generation)
        {
            return Err(invalid());
        }
        // The only path used from the candidate is a constrained generation
        // under the already verified private home. Never resolve a project path.
        let dir = home.join(generation);
        if !dir.symlink_metadata()?.is_dir() || dir.canonicalize()? != dir
            || !Ledger::marked(&dir, generation)?
        {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn archive(home: &Path, raw: &str) -> io::Result<File> {
    recognized(home, raw)?;
    let path = home.join("grants-v1.uncommitted");
    let backup = match open(&path, File::options().create_new(true).write(true)) {
        Ok(mut fresh) => {
            fresh.write_all(raw.as_bytes())?;
            fresh
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            let mut existing = open(&path, File::options().read(true).write(true))?;
            if existing.metadata()?.len() != raw.len() as u64 {
                return Err(invalid());
            }
            let mut bytes = vec![0; raw.len()];
            existing.read_exact(&mut bytes)?;
            if bytes != raw.as_bytes() {
                return Err(invalid());
            }
            existing
        }
        Err(e) => return Err(e),
    };
    backup.sync_all()?;
    Ok(backup)
}
