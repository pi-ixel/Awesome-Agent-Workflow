// One Windows x64 process snapshot, following creation times to exclude reused PIDs.
// No command lines, process names, or per-process data cross the UI boundary.
#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn tree_pws() -> Option<u64> {
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQuerySystemInformation(
            class: u32,
            buf: *mut std::ffi::c_void,
            size: u32,
            used: *mut u32,
        ) -> i32;
    }
    let mut length = 0;
    // SYSTEM_PROCESS_INFORMATION. Fail closed on unexpected lengths or layout.
    unsafe { NtQuerySystemInformation(5, std::ptr::null_mut(), 0, &mut length) };
    if length == 0 || length > 16 * 1024 * 1024 {
        return None;
    }
    let mut storage = vec![0u64; (length as usize + 65536).div_ceil(8)];
    // The buffer is aligned, writable, and kept alive for the entire traversal.
    if unsafe {
        NtQuerySystemInformation(
            5,
            storage.as_mut_ptr().cast(),
            (storage.len() * 8) as u32,
            &mut length,
        )
    } != 0
    {
        return None;
    }
    let mut rows = std::collections::HashMap::new();
    let mut offset = 0usize;
    loop {
        if offset + 104 > length as usize || !offset.is_multiple_of(8) {
            return None;
        }
        let row = storage.get(offset / 8..offset / 8 + 13)?;
        let next = row[0] as u32;
        if rows.insert(row[10], (row[11], row[4], row[1])).is_some() {
            return None;
        }
        if next == 0 {
            break;
        }
        if next < 104 {
            return None;
        }
        offset += next as usize;
    }
    let mut pending = vec![std::process::id() as u64];
    let mut total = 0u64;
    while let Some(pid) = pending.pop() {
        let (_, born, bytes) = rows.remove(&pid)?;
        if born == 0 || bytes > i64::MAX as u64 {
            return None;
        }
        total = total.checked_add(bytes)?;
        pending.extend(rows.iter().filter_map(|(&child, &(parent, created, _))| {
            (parent == pid && created >= born).then_some(child)
        }));
    }
    (total > 0).then_some(total)
}
#[cfg(not(all(windows, target_arch = "x86_64")))]
pub(super) fn tree_pws() -> Option<u64> {
    None
}
