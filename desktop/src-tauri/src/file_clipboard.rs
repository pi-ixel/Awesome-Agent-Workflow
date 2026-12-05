#[derive(Default, serde::Serialize)]
pub struct FileClipboard {
    reference: Option<String>,
    paths: Vec<String>,
}

#[tauri::command]
pub fn read_file_clipboard(webview: tauri::Webview) -> Result<FileClipboard, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以粘贴文件".into());
    }
    #[cfg(windows)]
    return windows::read();
    #[cfg(not(windows))]
    Ok(FileClipboard::default())
}

#[tauri::command]
pub fn write_file_clipboard(
    webview: tauri::Webview,
    reference: String,
    path: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以复制文件".into());
    }
    if reference.len() > 262_144 || path.is_empty() || path.contains('\0') {
        return Err("文件路径无法复制".into());
    }
    #[cfg(windows)]
    return windows::write(
        webview.window().hwnd().map_err(|e| e.to_string())?.0,
        &reference,
        &path,
    );
    #[cfg(not(windows))]
    Err("系统剪贴板文件引用暂不可用".into())
}

#[cfg(windows)]
mod windows {
    use super::FileClipboard;
    use std::ptr::{copy_nonoverlapping, null_mut};
    use windows_sys::Win32::{
        Foundation::{GlobalFree, HWND},
        System::{
            DataExchange::{
                CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard,
                RegisterClipboardFormatW, SetClipboardData,
            },
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock},
            Ole::{CF_HDROP, CF_UNICODETEXT},
        },
        UI::Shell::{DragQueryFileW, HDROP},
    };

    struct Clipboard;

    impl Clipboard {
        fn open(owner: HWND) -> Result<Self, String> {
            if unsafe { OpenClipboard(owner) } == 0 {
                return Err("剪贴板暂不可用，请重试".into());
            }
            Ok(Self)
        }
    }

    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe { CloseClipboard() };
        }
    }

    fn reference_format() -> u32 {
        let name: Vec<u16> = "AAW.WorkspaceFileReference.v1\0".encode_utf16().collect();
        unsafe { RegisterClipboardFormatW(name.as_ptr()) }
    }

    pub fn read() -> Result<FileClipboard, String> {
        let _clipboard = Clipboard::open(null_mut())?;
        let format = reference_format();
        let mut result = FileClipboard::default();
        if format != 0 {
            let handle = unsafe { GetClipboardData(format) };
            if !handle.is_null() {
                let size = unsafe { GlobalSize(handle) };
                if size > 0 && size <= 524_288 {
                    let data = unsafe { GlobalLock(handle) }.cast::<u8>();
                    if !data.is_null() {
                        let bytes = unsafe { std::slice::from_raw_parts(data, size) };
                        result.reference = bytes
                            .split(|byte| *byte == 0)
                            .next()
                            .and_then(|value| std::str::from_utf8(value).ok())
                            .map(str::to_owned);
                        unsafe { GlobalUnlock(handle) };
                    }
                }
            }
        }
        let drop = unsafe { GetClipboardData(u32::from(CF_HDROP)) };
        result.paths = read_drop_paths(drop);
        Ok(result)
    }

    fn read_drop_paths(drop: HDROP) -> Vec<String> {
        let mut paths = Vec::new();
        if drop.is_null() {
            return paths;
        }
        let count = unsafe { DragQueryFileW(drop, u32::MAX, null_mut(), 0) };
        for index in 0..count {
            let len = unsafe { DragQueryFileW(drop, index, null_mut(), 0) };
            if len == 0 {
                continue;
            }
            let mut units = vec![0u16; len as usize + 1];
            let len = unsafe { DragQueryFileW(drop, index, units.as_mut_ptr(), len + 1) };
            if len > 0 {
                paths.push(String::from_utf16_lossy(&units[..len as usize]));
            }
        }
        paths
    }

    fn set_data<T: Copy>(format: u32, data: &[T]) -> Result<(), String> {
        let handle = unsafe { GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of_val(data)) };
        if !handle.is_null() {
            let dest = unsafe { GlobalLock(handle) }.cast::<T>();
            if !dest.is_null() {
                unsafe {
                    copy_nonoverlapping(data.as_ptr(), dest, data.len());
                    GlobalUnlock(handle);
                    if !SetClipboardData(format, handle).is_null() {
                        return Ok(());
                    }
                }
            }
            unsafe { GlobalFree(handle) };
        }
        Err("无法写入文件剪贴板".into())
    }

    pub fn write(owner: HWND, reference: &str, path: &str) -> Result<(), String> {
        let _clipboard = Clipboard::open(owner)?;
        let format = reference_format();
        if format == 0 || unsafe { EmptyClipboard() } == 0 {
            return Err("无法写入文件剪贴板".into());
        }
        let text: Vec<u16> = path.encode_utf16().chain([0]).collect();
        let reference = [reference.as_bytes(), &[0]].concat();
        set_data(u32::from(CF_UNICODETEXT), &text)?;
        set_data(format, &reference)
    }

    #[test]
    fn reads_a_unicode_shell_selection_without_touching_the_clipboard() {
        use windows_sys::Win32::UI::Shell::DROPFILES;

        let file = r"D:\参考资料\有空格的文档.pdf";
        let folder = format!(r"D:\参考资料\{}", "子目录".repeat(100));
        let names: Vec<u16> = [file, &folder]
            .join("\0")
            .encode_utf16()
            .chain([0, 0])
            .collect();
        let offset = std::mem::size_of::<DROPFILES>();
        let handle = unsafe {
            GlobalAlloc(
                GMEM_MOVEABLE,
                offset + std::mem::size_of_val(names.as_slice()),
            )
        };
        assert!(!handle.is_null());
        let data = unsafe { GlobalLock(handle) }.cast::<DROPFILES>();
        assert!(!data.is_null());
        unsafe {
            data.write(DROPFILES {
                pFiles: offset as u32,
                pt: Default::default(),
                fNC: 0,
                fWide: 1,
            });
            copy_nonoverlapping(names.as_ptr(), data.add(1).cast(), names.len());
            GlobalUnlock(handle);
        }
        let paths = read_drop_paths(handle);
        unsafe { GlobalFree(handle) };
        assert_eq!(paths, [file.to_owned(), folder]);
    }
}
