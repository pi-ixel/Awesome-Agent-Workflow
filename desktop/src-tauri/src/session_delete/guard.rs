//! 删除会话文件时的文件系统防护：拒绝符号链接与目录联接，持句柄防止检查期间被替换，按「创建时间:大小:修改时间」确认文件身份。

use std::{
    fs::{self, File, OpenOptions},
    path::Path,
    time::UNIX_EPOCH,
};

pub(super) fn metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(value) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if value.file_attributes() & 0x400 != 0 {
                    return Err("拒绝删除目录联接或重解析点".into());
                }
            }
            if value.file_type().is_symlink() {
                return Err("拒绝删除符号链接".into());
            }
            Ok(Some(value))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

// 检查子项期间禁止 Windows 目录被重命名或替换。
pub(super) fn directory_guard(path: &Path) -> Result<File, String> {
    let meta = metadata(path)?.ok_or("会话目录已变化")?;
    if !meta.is_dir() {
        return Err("会话目录类型不匹配".into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options
            .custom_flags(0x0200_0000 | 0x0020_0000)
            .share_mode(3);
    }
    let guard = options.open(path).map_err(|e| e.to_string())?;
    // 句柄取得前目录可能变化；持锁后再次检查，避免跟随新换入的重解析点。
    if !metadata(path)?.ok_or("会话目录已变化")?.is_dir() {
        return Err("会话目录类型不匹配".into());
    }
    Ok(guard)
}

pub(super) fn created(meta: &fs::Metadata) -> Result<u128, String> {
    meta.created()
        .map_err(|e| e.to_string())?
        .duration_since(UNIX_EPOCH)
        .map(|t| t.as_nanos())
        .map_err(|e| e.to_string())
}

pub(super) fn revision(path: &Path) -> Result<String, String> {
    revision_of(&metadata(path)?.ok_or("会话文件已变化")?)
}

pub(super) fn revision_of(meta: &fs::Metadata) -> Result<String, String> {
    Ok(format!(
        "{}:{}:{}",
        created(meta)?,
        meta.len(),
        meta.modified()
            .map_err(|e| e.to_string())?
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos()
    ))
}

pub(super) fn remove_file(path: &Path, expected_revision: Option<&str>) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000).share_mode(4);
    }
    let guard = options
        .open(path)
        .map_err(|e| format!("文件仍被占用或无法访问：{e}"))?;
    let meta = metadata(path)?.ok_or("待删除文件已变化")?;
    if !meta.is_file() {
        return Err("待删除文件不是普通文件".into());
    }
    if let Some(expected) = expected_revision {
        if revision_of(&meta)? != expected
            || revision_of(&guard.metadata().map_err(|e| e.to_string())?)? != expected
        {
            return Err("会话文件身份已变化".into());
        }
    }
    fs::remove_file(path).map_err(|e| e.to_string())
}
