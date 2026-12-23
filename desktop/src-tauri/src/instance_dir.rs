//! 当前用户的实例目录：实例锁和收件目录都在这里，不随资料目录搬迁。
//! 桌面程序和命令行 `aaw` 共用本文件，不能依赖桌面程序的其他模块。
use std::io;
use std::path::PathBuf;

pub fn instance_dir() -> io::Result<PathBuf> {
    // 开发构建可以另用一个实例目录，好与另一份开发版同时运行（发布构建没有这个开关）。
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("AAW_DEV_INSTANCE_DIR") {
        return Ok(PathBuf::from(dir));
    }
    #[cfg(windows)]
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(windows))]
    let local = dirs::data_local_dir();
    local
        .map(|path| path.join("com.aaw.desktop"))
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "找不到当前用户的本地数据目录"))
}
