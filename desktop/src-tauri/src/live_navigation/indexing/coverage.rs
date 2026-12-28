//! One outstanding request per indexing pass. On the first change or coverage
//! gap retire the lease. The next pass must observe the tree from scratch.
//! Never use this notification alone to authorize a source read.
use super::*;
use crate::panel_files::identity::DirectoryIdentity;
use std::{
    fs::File,
    io,
    os::windows::{fs::OpenOptionsExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    ptr::{null, null_mut},
    sync::Weak,
};
use windows_sys::Win32::{
    Foundation::{ERROR_NOTIFY_ENUM_DIR, ERROR_SUCCESS, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY,
        FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        FILE_NOTIFY_CHANGE_SECURITY, FILE_NOTIFY_CHANGE_ATTRIBUTES,
        ReadDirectoryChangesW,
    },
    System::{
        IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
        Threading::{CreateEventW, INFINITE, SetEvent, WaitForMultipleObjects, WaitForSingleObject},
    },
};

fn event() -> io::Result<OwnedHandle> {
    // SAFETY: fresh unnamed manual-reset event with no inherited handles.
    let raw = unsafe { CreateEventW(null(), 1, 0, null()) };
    if raw.is_null() { return Err(io::Error::last_os_error()); }
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub(super) struct Lease(Arc<OwnedHandle>, DirectoryIdentity, Arc<AtomicBool>, Arc<OwnedHandle>);
impl Lease {
    pub(super) fn valid(&self, root: &Path) -> bool {
        self.1.check(root).is_ok() && self.uninterrupted()
    }
    pub(super) fn uninterrupted(&self) -> bool {
        // A completed request may still be awaiting its handler.
        (unsafe { WaitForSingleObject(self.3.as_raw_handle(), 0) } == WAIT_TIMEOUT)
            && !self.2.load(Ordering::Acquire)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        // SAFETY: the waiting thread holds another strong reference.
        unsafe { SetEvent(self.0.as_raw_handle()); }
    }
}

#[derive(Debug, PartialEq)]
enum Notice { Changed, Overflow, Disconnected }

fn notice(error: u32, bytes: u32) -> Notice {
    match (error, bytes) {
        (ERROR_SUCCESS, 0) | (ERROR_NOTIFY_ENUM_DIR, _) => Notice::Overflow,
        (ERROR_SUCCESS, _) => Notice::Changed,
        _ => Notice::Disconnected,
    }
}

fn retire(scope: &Scope, pass: &Pass, event: Notice) {
    // Serialize replacement and cancellation without holding the slot during invalidate().
    let Ok(_lifecycle) = scope.indexing.2.lock() else { return };
    if !pass.current(scope) || !scope.indexing.0.lock().is_ok_and(|slot| {
        slot.as_ref().is_some_and(|p| std::ptr::eq(p.as_ref(), pass))
    }) { return; }
    // On Windows the first traversal itself can coincide with a burst of
    // directory writes. Retire everything as usual, then allow ONE clean
    // scan after that enumeration drains. Never recover a coverage gap,
    // a cancelled pass, or a pass that has begun indexing.
    let drain = (event == Notice::Changed && pass.retry_scan
        && pass.state.lock().is_ok_and(|s| s.phase == "scanning"))
        .then(|| scope.catalog.lock().ok()?.upgrade()).flatten();
    scope.forget(&[]);
    if let Some(search) = drain
        && let Some(owner) = active().filter(|s| std::ptr::eq(s.as_ref(), scope))
        && !scope.revoked.load(Ordering::Acquire) && settings::running()
        && !lifecycle::closing()
        && let Ok(mut slot) = scope.indexing.0.lock()
        && slot.as_ref().is_some_and(|p| std::ptr::eq(p.as_ref(), pass))
        && let Ok(next) = start(&owner, pass.notify.clone(), pass.started, Some(search))
    {
        *slot = Some(next);
    }
}

pub(super) fn disconnect(scope: &Scope, pass: &Pass) {
    retire(scope, pass, Notice::Disconnected);
}

pub(super) fn arm(scope: &Arc<Scope>, pass: &Arc<Pass>) -> io::Result<Lease> {
    let identity = DirectoryIdentity::open(&scope.root)?;
    let file = File::options().access_mode(FILE_LIST_DIRECTORY)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&scope.root)?;
    let stop = Arc::new(event()?);
    identity.check_handle(&file)?;
    let lost = Arc::new(AtomicBool::new(false));
    let done = Arc::new(event()?);
    let lease = Lease(stop.clone(), identity, lost.clone(), done.clone());
    let (send, recv) = std::sync::mpsc::channel();
    let owner: Weak<Scope> = Arc::downgrade(scope);
    let job = Arc::downgrade(pass);
    std::thread::Builder::new().name("index-coverage".into()).spawn(move || {
        let mut startup = Some(send);
        loop {
        let handles = [stop.as_raw_handle(), done.as_raw_handle()];
        let mut op = OVERLAPPED { hEvent: handles[1], ..Default::default() };
        let mut buffer = [0u32; 1024];
        let mut count = 0;
        let dir = file.as_raw_handle();
        // SAFETY: the directory, aligned buffer, events and OVERLAPPED remain
        // alive on this thread until the final (also cancelled) completion.
        let started = unsafe { ReadDirectoryChangesW(
            dir, buffer.as_mut_ptr().cast(), std::mem::size_of_val(&buffer) as u32, 1,
            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME |
            FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE |
            FILE_NOTIFY_CHANGE_SECURITY | FILE_NOTIFY_CHANGE_ATTRIBUTES,
            null_mut(), &mut op, None,
        ) };
        if started == 0 {
            if let Some(send) = startup.take() {
                let _ = send.send(Err(io::Error::last_os_error()));
            } else if let (Some(scope), Some(pass)) = (owner.upgrade(), job.upgrade()) {
                lost.store(true, Ordering::Release);
                disconnect(&scope, &pass);
            }
            return;
        }
        let abandoned = startup.take().is_some_and(|send| send.send(Ok(())).is_err());
        let waited = if abandoned { WAIT_OBJECT_0 } else {
            unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) }
        };
        if waited != WAIT_OBJECT_0 + 1 {
            unsafe { CancelIoEx(dir, &op); }
        }
        let complete = unsafe { GetOverlappedResult(dir, &op, &mut count, 1) };
        if waited == WAIT_OBJECT_0 { return; }
        let code = if complete == 0 {
            io::Error::last_os_error().raw_os_error().unwrap_or(-1) as u32
        } else { ERROR_SUCCESS };
        let reason = notice(code, count);eprintln!("HD watch {reason:?} {count} bytes code {code}");
        if reason == Notice::Changed && excluded_batch(&buffer, count as usize) {
            continue;
        }
        lost.store(true, Ordering::Release);
        if let (Some(scope), Some(pass)) = (owner.upgrade(), job.upgrade()) {
            retire(&scope, &pass, reason);
        }
        break;
        }
    })?;
    recv.recv().map_err(|_| io::Error::other("watch failed to start"))??;
    Ok(lease)
}

#[cfg(test)]
pub(in crate::live_navigation) fn inject(scope: &Scope, error: u32, bytes: u32) {
    let pass = scope.indexing.0.lock().unwrap().clone().unwrap();
    let event = notice(error, bytes);
    assert_eq!(event, Notice::Overflow);
    retire(scope, &pass, event);
}

fn excluded_batch(buffer: &[u32], count: usize) -> bool {
    if count == 0 || count > std::mem::size_of_val(buffer) { return false; }
    let bytes = buffer.iter().flat_map(|v| v.to_le_bytes()).take(count).collect::<Vec<_>>();
    let mut rest = &bytes[..];
    while rest.len() >= 12 {
        let next = u32::from_le_bytes(rest[..4].try_into().unwrap()) as usize;
        let len = u32::from_le_bytes(rest[8..12].try_into().unwrap()) as usize;
        if len == 0 || len % 2 != 0 || len > rest.len() - 12 { return false; }
        let units = rest[12..12+len].chunks_exact(2).map(|p| u16::from_le_bytes([p[0], p[1]])).collect::<Vec<_>>();
        let Ok(name) = String::from_utf16(&units) else { return false; };
        eprintln!("HD watch action={} path={name:?}",u32::from_le_bytes(rest[4..8].try_into().unwrap()));
        if !name.split('\\').rev().skip(1).any(|s| crate::panel_file_search::always_excluded(&s.to_ascii_lowercase())) {
            return false;
        }
        if next == 0 { return true; }
        if next < 12 + len || next >= rest.len() { return false; }
        rest = &rest[next..];
    }
    false
}

#[cfg(test)]
pub(in crate::live_navigation) fn mark_lost(scope: &Scope) {
    let pass = scope.indexing.0.lock().unwrap().clone().unwrap();
    let guard = pass.coverage.lock().unwrap();
    guard.as_ref().unwrap().2.store(true, Ordering::Release);
}

#[cfg(test)]
pub(in crate::live_navigation) fn initial_recovery(scope: &Arc<Scope>) {
    // Hold admission so events always race scanning, never a published batch.
    let _foreground = scope.indexing.foreground();
    let run = |op| dispatch(scope, op, None).unwrap();
    let job = || scope.indexing.0.lock().unwrap().clone().unwrap();
    for event in [Notice::Overflow, Notice::Disconnected] {
        let _listing = scope.index();
        assert_eq!(run("indexStart")["phase"], "scanning");
        retire(scope, &job(), event);
        assert_eq!(run("indexStatus")["phase"], "invalidated");
    }
    for cancel in [false, true] {
        let old = scope.index();
        let before = scope.epoch.load(Ordering::Acquire);
        assert_eq!(run("indexStart")["phase"], "scanning");
        let first = job();
        retire(scope, &first, Notice::Changed);
        assert!(!first.current(scope));
        assert!(scope.epoch.load(Ordering::Acquire) > before);
        assert_eq!(run("indexStatus")["phase"], "scanning");
        let next = job();
        assert!(!Arc::ptr_eq(&first, &next));
        assert_eq!(first.started, next.started);
        let fresh = scope.index();
        assert!(!Arc::ptr_eq(&old, &fresh));
        if cancel {
            assert_eq!(run("indexCancel")["phase"], "cancelled");
            retire(scope, &next, Notice::Changed);
            assert_eq!(run("indexStatus")["phase"], "cancelled");
        } else {
            retire(scope, &next, Notice::Changed);
            assert_eq!(run("indexStatus")["phase"], "invalidated");
        }
    }
}
