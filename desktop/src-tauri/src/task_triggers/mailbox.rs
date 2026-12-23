//! 收件目录的约定：名称规则和事件文件的写法。
//! 桌面程序和命令行 `aaw` 共用本文件，不能依赖桌面程序的其他模块。
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

pub fn root(instance: &Path) -> PathBuf {
    instance.join("trigger-inbox")
}

pub fn is_name(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// 写进收件目录。目录存在与否就是这个名称有没有启用。
#[cfg_attr(not(test), allow(dead_code))]
pub fn deliver(root: &Path, name: &str, title: Option<&str>, input: &str) -> Result<(), String> {
    if !is_name(name) {
        return Err(format!("名称“{name}”不对，只能用字母、数字、- 和 _"));
    }
    let folder = root.join(name);
    if !folder.is_dir() {
        return Err(format!("没有名为 {name} 的任务，或者它没有启用"));
    }
    let input = input.trim_start_matches('\u{feff}').trim();
    let data = match serde_json::from_str::<Value>(input) {
        Ok(value) => value,
        Err(_) if input.is_empty() => Value::Null,
        Err(_) => json!({"text": input}),
    };
    let title = title
        .or_else(|| data.get("title").and_then(Value::as_str))
        .map(|title| brief(title, 200))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| name.to_owned());
    // 名称按时间排序；先写临时文件再改名，AAW 不会读到写了一半的内容。
    let id = format!("{:013}-{}", chrono::Utc::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
    let draft = folder.join(format!("{id}.tmp"));
    let write = || -> io::Result<()> {
        let mut file = std::fs::File::create_new(&draft)?;
        file.write_all(json!({"title": title, "data": data}).to_string().as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&draft, folder.join(format!("{id}.json")))
    };
    write().map_err(|error| {
        let _ = std::fs::remove_file(&draft);
        format!("事件没有送出：{error}")
    })
}

pub fn brief(text: &str, limit: usize) -> String {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default();
    match line.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_owned(),
    }
}

/// 多数工具输出 UTF-8；`cmd` 自己的报错等用系统代码页。
pub fn decode(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_owned();
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Globalization::{CP_OEMCP, MultiByteToWideChar};
        let size = MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), bytes.len() as i32, std::ptr::null_mut(), 0);
        if size > 0 {
            let mut wide = vec![0u16; size as usize];
            MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), bytes.len() as i32, wide.as_mut_ptr(), size);
            return String::from_utf16_lossy(&wide);
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}
