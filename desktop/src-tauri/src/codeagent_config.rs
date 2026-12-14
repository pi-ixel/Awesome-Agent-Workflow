//! CodeAgent 用户目录。项目内的 .cac 和用户主目录的 .cac.json 是独立约定。
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
};

pub(crate) fn choose(
    explicit: Option<&str>,
    vendor: Option<&OsStr>,
    home: Option<&Path>,
) -> Result<PathBuf, &'static str> {
    let path = match explicit
        .map(OsStr::new)
        .or_else(|| vendor.filter(|v| !v.is_empty()))
    {
        Some(path) => PathBuf::from(path),
        None => home.ok_or("无法定位 CodeAgent 用户目录")?.join(".cac"),
    };
    if !is_local(&path)
        || path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err("CodeAgent 配置目录必须是本机绝对路径");
    }
    Ok(path)
}

pub(crate) fn root(home: &Path) -> Result<PathBuf, &'static str> {
    // 单元测试和迁移演练使用注入的用户目录，禁止把凭据读取和删除操作指向宿主机。
    let vendor = if cfg!(any(test, feature = "migration-smoke")) {
        None
    } else {
        std::env::var_os("CODEAGENT_CONFIG_DIR")
    };
    let path = choose(None, vendor.as_deref(), Some(home))?;
    if vendor.is_some_and(|s| !s.is_empty())
        && !(path.is_dir() && path.canonicalize().is_ok_and(|p| is_local(&p)))
    {
        return Err("无法核验 CodeAgent 配置目录");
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
