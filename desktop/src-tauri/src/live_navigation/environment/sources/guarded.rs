use super::{Failure, Result};
use std::{fs::File, path::Path, time::SystemTime};

#[derive(PartialEq, Eq)]
pub(super) struct Identity {
    device: u64,
    file: u64,
    pub size: u64,
    modified: SystemTime,
}

pub(super) fn open(path: &Path) -> Result<(File, Identity)> {
    if !super::super::local(path) {
        return Err(Failure::Denied);
    }
    let file = walk(path).map_err(|_| Failure::Denied)?;
    let identity = identify(&file)?;
    Ok((file, identity))
}

pub(super) fn identify(file: &File) -> Result<Identity> {
    let meta = file.metadata().map_err(|_| Failure::Stale)?;
    if !meta.is_file() || !super::super::plain(&meta) {
        return Err(Failure::Denied);
    }
    #[cfg(unix)]
    let (device, id, links) = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino(), meta.nlink())
    };
    #[cfg(windows)]
    let (device, id, links) = {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file owns its handle and info is valid through the call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(Failure::Denied);
        }
        (
            u64::from(info.dwVolumeSerialNumber),
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
            u64::from(info.nNumberOfLinks),
        )
    };
    if links != 1 {
        return Err(Failure::Denied);
    }
    Ok(Identity {
        device,
        file: id,
        size: meta.len(),
        modified: meta.modified().map_err(|_| Failure::Denied)?,
    })
}

#[cfg(unix)]
fn walk(path: &Path) -> std::io::Result<File> {
    use rustix::fs::{Mode, OFlags, openat};
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let mut parent = rustix::fs::open("/", flags | OFlags::DIRECTORY, Mode::empty())?;
    let mut parts = path
        .strip_prefix("/")
        .map_err(std::io::Error::other)?
        .iter()
        .peekable();
    while let Some(name) = parts.next() {
        let mode = if parts.peek().is_none() {
            flags
        } else {
            flags | OFlags::DIRECTORY
        };
        parent = openat(&parent, name, mode, Mode::empty())?;
    }
    Ok(parent.into())
}

#[cfg(windows)]
fn walk(path: &Path) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    // Deny delete-sharing on every ancestor until the leaf handle is obtained.
    let mut parents = Vec::new();
    for dir in path
        .ancestors()
        .skip(1)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        if dir.parent().is_none() {
            continue;
        }
        let handle = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(dir)?;
        let meta = handle.metadata()?;
        if !meta.is_dir() || !super::super::plain(&meta) {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        parents.push(handle);
    }
    File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}
