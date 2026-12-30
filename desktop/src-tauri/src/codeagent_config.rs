//! CodeAgent 用户目录。项目内的 .cac 和用户主目录的 .cac.json 是独立约定。
use std::path::{Path, PathBuf};

pub(crate) fn root(home: &Path) -> Result<PathBuf, &'static str> {
    checked(home.join(".cac"))
}

pub(crate) fn checked(path: PathBuf) -> Result<PathBuf, &'static str> {
    if !is_local(&path)
        || path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err("CodeAgent 配置目录必须是本机绝对路径");
    }
    Ok(path)
}

pub(crate) fn is_local(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let mut parts = path.components();
        // 排除 UNC、设备路径和备用数据流。
        path.is_absolute()
            && matches!(parts.next(), Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            && parts.all(|part| !part.as_os_str().to_string_lossy().contains(':'))
    }
    #[cfg(not(windows))]
    path.is_absolute()
}
