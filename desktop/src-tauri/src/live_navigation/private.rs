//! Windows local profile only. Never take a cache directory from IPC.
use std::path::{Path, PathBuf};
#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        ffi::c_void,
        os::windows::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        ptr::null_mut,
    };
    type Ptr = *mut c_void;
    #[repr(C)]
    struct Attributes {
        size: u32,
        sd: Ptr,
        inherit: i32,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            s: *const u16,
            rev: u32,
            out: *mut Ptr,
            len: *mut u32,
        ) -> i32;
        fn GetFileSecurityW(
            path: *const u16,
            info: u32,
            sd: Ptr,
            size: u32,
            needed: *mut u32,
        ) -> i32;
        fn GetSecurityDescriptorDacl(
            sd: Ptr,
            present: *mut i32,
            acl: *mut Ptr,
            defaulted: *mut i32,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LocalFree(mem: Ptr) -> Ptr;
        fn CreateDirectoryW(path: *const u16, attr: *const Attributes) -> i32;
        fn GetFileInformationByHandle(handle: Ptr, out: *mut [u32; 13]) -> i32;
        fn GetDriveTypeW(path: *const u16) -> u32;
    }
    fn acl(sd: Ptr) -> Option<Vec<u8>> {
        let (mut present, mut acl, mut defaulted) = (0, null_mut(), 0);
        // Both callers pass OS-produced descriptors alive through the copy.
        unsafe {
            if GetSecurityDescriptorDacl(sd, &mut present, &mut acl, &mut defaulted) == 0
                || present == 0
                || acl.is_null()
            {
                return None;
            }
            let len = *acl.cast::<u16>().add(1) as usize;
            Some(std::slice::from_raw_parts(acl.cast::<u8>(), len).to_vec())
        }
    }
    pub fn physical(root: &Path) -> Option<String> {
        let file = std::fs::OpenOptions::new()
            .access_mode(0x80)
            .custom_flags(0x02000000)
            .open(root)
            .ok()?;
        // BY_HANDLE_FILE_INFORMATION is thirteen DWORDs, including FILETIME pairs.
        let mut info = [0u32; 13];
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info[11] | info[12] == 0
        {
            return None;
        }
        Some(format!(
            "{:08x}{:08x}{:08x}{:08x}{:08x}",
            info[7], info[11], info[12], info[1], info[2]
        ))
    }
    pub fn home(data: &Path, local: &Path, create: bool) -> Option<PathBuf> {
        if data != local || !local.is_absolute() || !local.is_dir() {
            return None;
        }
        let path = local.join("navigation-v1");
        if !create && !path.is_dir() {
            return None;
        }
        for p in local.ancestors() {
            if p.symlink_metadata().ok()?.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
        if unsafe { GetDriveTypeW(wide(local.ancestors().last()?).as_ptr()) } != 3 {
            return None;
        }
        let name = wide(&path);
        let spec: Vec<u16> = "D:P(A;OICI;FA;;;OW)\0".encode_utf16().collect();
        let mut sd = null_mut();
        // Protected owner-rights DACL at creation, then compare the actual DACL
        // on every open. Never fix permissions on an existing directory.
        unsafe {
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                spec.as_ptr(),
                1,
                &mut sd,
                null_mut(),
            ) == 0
            {
                return None;
            }
            let expected = acl(sd);
            let attr = Attributes {
                size: std::mem::size_of::<Attributes>() as u32,
                sd,
                inherit: 0,
            };
            if create && !path.exists() {
                CreateDirectoryW(name.as_ptr(), &attr);
            }
            LocalFree(sd);
            if !path.is_dir() || path.symlink_metadata().ok()?.file_attributes() & 0x400 != 0 {
                return None;
            }
            let mut buf = [0u64; 512];
            let mut needed = 0;
            if GetFileSecurityW(name.as_ptr(), 4, buf.as_mut_ptr().cast(), 4096, &mut needed) == 0
                || acl(buf.as_mut_ptr().cast())? != expected?
            {
                return None;
            }
        }
        Some(path)
    }
}
#[cfg(windows)]
pub use platform::{home, physical};
#[cfg(not(windows))]
pub fn physical(_: &Path) -> Option<String> {
    None
}
#[cfg(not(windows))]
pub fn home(_: &Path, _: &Path, _: bool) -> Option<PathBuf> {
    None
}
