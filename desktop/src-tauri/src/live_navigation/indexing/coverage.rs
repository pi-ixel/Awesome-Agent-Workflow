//! One outstanding request per indexing pass. On the first change or coverage
//! gap retire the lease. The next pass must observe the tree from scratch.
//! Never use this notification alone to authorize a source read.
use super::*;
use std::{
    fs::File,
    io,
    os::windows::{fs::OpenOptionsExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    ptr::{null, null_mut},
    sync::Weak,
};
use windows_sys::Win32::{
    Foundation::{ERROR_NOTIFY_ENUM_DIR, ERROR_SUCCESS, WAIT_OBJECT_0},
    Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY,
        FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        ReadDirectoryChangesW,
    },
    System::{
        IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
        Threading::{CreateEventW, INFINITE, SetEvent, WaitForMultipleObjects},
    },
};

fn event() -> io::Result<OwnedHandle> {
    // SAFETY: fresh unnamed manual-reset event with no inherited handles.
    let raw = unsafe { CreateEventW(null(), 1, 0, null()) };
    if raw.is_null() { return Err(io::Error::last_os_error()); }
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub(super) struct Lease(Arc<OwnedHandle>);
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
    if !pass.current(scope) { return; }
    match event {
        Notice::Changed | Notice::Overflow | Notice::Disconnected => scope.forget(&[]),
    }
}

pub(super) fn arm(scope: &Arc<Scope>, pass: &Arc<Pass>) -> io::Result<Lease> {
    let file = File::options().access_mode(FILE_LIST_DIRECTORY)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED)
        .open(&scope.root)?;
    let stop = Arc::new(event()?);
    let lease = Lease(stop.clone());
    let done = event()?;
    let (send, recv) = std::sync::mpsc::channel();
    let owner: Weak<Scope> = Arc::downgrade(scope);
    let job = Arc::downgrade(pass);
    std::thread::Builder::new().name("index-coverage".into()).spawn(move || {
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
            FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE,
            null_mut(), &mut op, None,
        ) };
        if started == 0 {
            let _ = send.send(Err(io::Error::last_os_error()));
            return;
        }
        let abandoned = send.send(Ok(())).is_err();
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
        if let (Some(scope), Some(pass)) = (owner.upgrade(), job.upgrade()) {
            retire(&scope, &pass, notice(code, count));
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
