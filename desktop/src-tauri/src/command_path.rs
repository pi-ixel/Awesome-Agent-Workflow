//! 把命令行 `aaw` 所在文件夹加进或移出当前用户的 PATH。
//! 由安装和卸载程序调用（不用 NSIS 改：它的字符串有长度上限，会截断较长的 PATH）。
//! 桌面程序和命令行 `aaw` 共用本文件，不能依赖桌面程序的其他模块。
use std::io;
use std::path::Path;

fn is_same(entry: &str, folder: &str) -> bool {
    let clean = |text: &str| text.trim().trim_matches('"').trim_end_matches('\\').to_lowercase();
    clean(entry) == clean(folder)
}

/// 改好的 PATH；已经是想要的样子时为 None。其他条目原样保留。
fn edited(path: &str, folder: &str, listed: bool) -> Option<String> {
    let has = path.split(';').any(|entry| is_same(entry, folder));
    if has == listed {
        return None;
    }
    if listed {
        let gap = if path.is_empty() || path.ends_with(';') { "" } else { ";" };
        return Some(format!("{path}{gap}{folder}"));
    }
    Some(path.split(';').filter(|entry| !is_same(entry, folder)).collect::<Vec<_>>().join(";"))
}

#[cfg(windows)]
mod registry {
    use super::*;
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_EXPAND_SZ, REG_SZ, RegType};
    use winreg::types::FromRegValue;

    /// 读出未展开的原文和类型，写回时不丢 `%变量%`。
    pub fn read(key: &RegKey) -> io::Result<(String, RegType)> {
        match key.get_raw_value("Path") {
            Ok(value) if value.vtype == REG_SZ || value.vtype == REG_EXPAND_SZ => {
                let kind = value.vtype.clone();
                Ok((String::from_reg_value(&value)?, kind))
            }
            Ok(_) => Err(io::Error::new(io::ErrorKind::InvalidData, "用户 PATH 的类型不对，没有修改")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok((String::new(), REG_EXPAND_SZ)),
            Err(error) => Err(error),
        }
    }

    pub fn change(key: &RegKey, folder: &str, listed: bool) -> io::Result<bool> {
        let (path, vtype) = read(key)?;
        let Some(path) = edited(&path, folder, listed) else {
            return Ok(false);
        };
        let bytes: Vec<u8> = path.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        key.set_raw_value("Path", &winreg::RegValue { bytes: bytes.into(), vtype })?;
        Ok(true)
    }

    pub fn environment(is_writable: bool) -> io::Result<RegKey> {
        let access = if is_writable { KEY_READ | KEY_WRITE } else { KEY_READ };
        RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags("Environment", access)
    }
}

#[allow(dead_code)]
pub fn is_listed(folder: &Path) -> bool {
    #[cfg(windows)]
    let path = registry::environment(false).and_then(|key| registry::read(&key)).map(|(path, _)| path).unwrap_or_default();
    #[cfg(not(windows))]
    let path = String::new();
    let folder = folder.to_string_lossy();
    path.split(';').any(|entry| is_same(entry, &folder))
}

/// 改完通知系统，之后打开的终端和程序就能用；已经开着的要重开。
#[allow(dead_code)]
pub fn set_listed(folder: &Path, listed: bool) -> io::Result<()> {
    #[cfg(windows)]
    if registry::change(&registry::environment(true)?, &folder.to_string_lossy(), listed)? {
        use windows_sys::Win32::UI::WindowsAndMessaging::{HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE};
        let area: Vec<u16> = "Environment\0".encode_utf16().collect();
        unsafe {
            SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, area.as_ptr() as isize, SMTO_ABORTIFHUNG, 1000, std::ptr::null_mut());
        }
    }
    #[cfg(not(windows))]
    let _ = (folder, listed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_only_its_own_entry() {
        let bin = r"C:\Apps\AAW Desktop\bin";
        assert_eq!(edited("", bin, true).unwrap(), bin);
        assert_eq!(edited(r"%USERPROFILE%\bin", bin, true).unwrap(), format!(r"%USERPROFILE%\bin;{bin}"));
        assert_eq!(edited(r"C:\a;", bin, true).unwrap(), format!(r"C:\a;{bin}"));
        assert_eq!(edited(r"C:\a;c:\apps\aaw desktop\BIN\", bin, true), None);
        assert_eq!(edited(&format!(r"C:\a;;{bin};D:\b"), bin, false).unwrap(), r"C:\a;;D:\b");
        assert_eq!(edited(r"C:\a", bin, false), None);
    }

    #[cfg(windows)]
    #[test]
    fn keeps_variables_and_type_in_the_registry() {
        use winreg::{RegKey, enums::*};
        let name = format!(r"Software\AAWPathTest-{}", uuid::Uuid::new_v4());
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = root.create_subkey(&name).unwrap();
        // 比 NSIS 的上限长，也要完整保留。
        let long = format!(r"%USERPROFILE%\工具;{}", r"C:\folder;".repeat(1500));
        let bytes: Vec<u8> = long.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        key.set_raw_value("Path", &winreg::RegValue { bytes: bytes.into(), vtype: REG_EXPAND_SZ }).unwrap();
        let added = registry::change(&key, r"C:\aaw\bin", true);
        let (path, kind) = registry::read(&key).unwrap();
        let removed = registry::change(&key, r"C:\aaw\bin", false);
        let (last, _) = registry::read(&key).unwrap();
        root.delete_subkey_all(&name).unwrap();
        assert!(added.unwrap() && removed.unwrap());
        assert_eq!(path, format!(r"{long}C:\aaw\bin"));
        assert!(kind == REG_EXPAND_SZ);
        assert_eq!(last.trim_end_matches(';'), long.trim_end_matches(';'));
    }
}
