//! SDK 只启动真实的 CodeAgent 程序。包装器用于定位安装目录，绝不交给 shell。
use super::{Result, discovery::canonical_dir, invalid};
use serde::Deserialize;
use std::{
    env,
    ffi::OsStr,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

const CLI: &str = if cfg!(windows) {
    "codeagentcli.exe"
} else {
    "codeagentcli"
};
const PROGRAM: &str = if cfg!(windows) {
    "codeagent.exe"
} else {
    "codeagent"
};
const ENTRIES: &[&str] = if cfg!(windows) {
    &[PROGRAM, "codeagent.cmd", "codeagent.bat", "codeagent", CLI]
} else {
    &[PROGRAM, CLI]
};

pub(super) fn resolve(binary: &str, config: Option<&str>) -> Result<(PathBuf, PathBuf)> {
    let binary = resolve_binary(binary.trim(), &env::var_os("PATH").unwrap_or_default())?;
    let config = resolve_config(
        config,
        env::var_os("CODEAGENT_CONFIG_DIR").as_deref(),
        env::home_dir(),
    )?;
    // 启动参数使用字符串，拒绝有损转换后可能指向其他文件的路径。
    if binary.to_str().is_none() || config.to_str().is_none() {
        return Err(invalid("CodeAgent 程序或配置目录的路径编码无效"));
    }
    Ok((binary, config))
}

fn resolve_config(
    config: Option<&str>,
    vendor: Option<&OsStr>,
    home: Option<PathBuf>,
) -> Result<PathBuf> {
    let chosen = config
        .map(OsStr::new)
        .or_else(|| vendor.filter(|s| !s.is_empty()));
    let path = if let Some(path) = chosen {
        PathBuf::from(path)
    } else {
        // 仅允许在宿主用户目录下初始化默认配置，不根据前端传入的路径创建目录。
        let home = home
            .filter(|p| is_local(p))
            .ok_or_else(|| invalid("无法定位 CodeAgent 用户目录"))?;
        let default = home.join(".cac");
        #[cfg(unix)]
        let created = {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&default)
        };
        #[cfg(not(unix))]
        let created = fs::create_dir(&default);
        if let Err(e) = created
            && e.kind() != ErrorKind::AlreadyExists
        {
            return Err(invalid("无法创建 CodeAgent 默认配置目录"));
        }
        default
    };
    if is_local(&path) {
        let actual = canonical_dir(&path)?;
        if is_local(&actual) {
            return Ok(actual);
        }
    }
    Err(invalid("CodeAgent 配置目录必须是本机绝对路径"))
}

fn is_local(path: &Path) -> bool {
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

fn resolve_binary(binary: &str, path: &OsStr) -> Result<PathBuf> {
    let selected = Path::new(binary);
    if is_local(selected) {
        return resolve_entry(selected);
    }
    let entry = ENTRIES
        .iter()
        .find(|name| name.eq_ignore_ascii_case(binary));
    let Some(entry) = entry else {
        return Err(invalid(
            "请填写 codeagent 或 CodeAgent 程序、安装目录的本机绝对路径",
        ));
    };
    let names = if entry.eq_ignore_ascii_case("codeagent") {
        ENTRIES
    } else {
        std::slice::from_ref(entry)
    };
    let cwd = env::current_dir()
        .and_then(|p| p.canonicalize())
        .map_err(|_| invalid("无法核验 CodeAgent 搜索目录"))?;
    search_path(path, names, &cwd)
}

fn search_path(path: &OsStr, names: &[&str], cwd: &Path) -> Result<PathBuf> {
    for dir in env::split_paths(path).filter(|dir| is_local(dir)) {
        // 不从工作目录或指向它的 PATH 别名启动程序。
        if let Some(file) = names.iter().map(|n| dir.join(n)).find(|p| p.is_file())
            && dir.canonicalize().is_ok_and(|p| is_local(&p) && p != cwd)
        {
            let program = resolve_entry(&file)?;
            if program.parent() != Some(cwd) {
                return Ok(program);
            }
        }
    }
    Err(invalid(
        "未在 PATH 中找到 CodeAgent，请在设置中选择安装目录或实际程序",
    ))
}

fn is_program(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(CLI) || name.eq_ignore_ascii_case(PROGRAM))
}

fn resolve_entry(path: &Path) -> Result<PathBuf> {
    if path.is_dir() {
        return installed_binary(path);
    }
    if !path.is_file() {
        return Err(invalid("找不到选定的 CodeAgent 程序"));
    }
    if is_program(path) {
        return checked_binary(path);
    }
    if cfg!(windows)
        && let Some(name) = path.file_name()
        && ENTRIES.iter().any(|entry| name.eq_ignore_ascii_case(entry))
        && let Some(root) = path.parent()
    {
        return installed_binary(root);
    }
    Err(invalid("请选择 CodeAgent 安装目录或实际的 CodeAgent 程序"))
}

fn checked_binary(path: &Path) -> Result<PathBuf> {
    let actual = path
        .canonicalize()
        .map_err(|_| invalid("找不到 CodeAgent 可执行文件"))?;
    if !is_local(&actual) || !is_program(&actual) || !actual.is_file() {
        return Err(invalid("CodeAgent 程序路径无效"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // 避免以二进制程序名运行脚本（包括 execvp 交由 shell 解释的文本）。
        let mut magic = [0u8; 4];
        if !actual
            .metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
            || fs::File::open(&actual)
                .and_then(|mut f| f.read_exact(&mut magic))
                .is_err()
            || !matches!(
                u32::from_be_bytes(magic),
                0x7f454c46 | 0xcffaedfe | 0xfeedfacf | 0xcafebabe | 0xcafebabf
            )
        {
            return Err(invalid("请直接选择 CodeAgent 的原生可执行文件"));
        }
    }
    Ok(actual)
}

#[derive(Deserialize)]
struct Current {
    version: String,
    path: String,
}

fn installed_binary(root: &Path) -> Result<PathBuf> {
    const MAX_CURRENT: u64 = 16 * 1024;
    let root = root
        .canonicalize()
        .map_err(|_| invalid("无法核验 CodeAgent 安装目录"))?;
    if !is_local(&root) {
        return Err(invalid("CodeAgent 必须安装在本机"));
    }
    let manifest = root.join("current.json");
    let candidate = match manifest.symlink_metadata() {
        Ok(meta) if meta.is_file() && meta.len() <= MAX_CURRENT => {
            let mut bytes = Vec::new();
            fs::File::open(&manifest)
                .and_then(|f| f.take(MAX_CURRENT + 1).read_to_end(&mut bytes))
                .map_err(|_| invalid("无法读取 CodeAgent 的 current.json"))?;
            if bytes.len() as u64 > MAX_CURRENT {
                return Err(invalid("CodeAgent 的 current.json 过大"));
            }
            let current: Current =
                serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
                    .map_err(|_| invalid("CodeAgent 的 current.json 格式无效"))?;
            // 每次解析时读取当前版本。只从匹配的版本号构造固定路径，拒绝越界和不一致的声明。
            let version = current.version;
            if !version.starts_with(|c: char| c.is_ascii_digit())
                || !version
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-+_".contains(&c))
                || version.ends_with('.')
                || current.path.replace('\\', "/") != format!("versions/{version}")
            {
                return Err(invalid("CodeAgent 的 current.json 版本路径无效"));
            }
            root.join("versions").join(version).join("bin").join(CLI)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => [
            root.join("bin").join(CLI),
            root.join(CLI),
            root.join(PROGRAM),
        ]
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| invalid("未找到 CodeAgent 安装信息，请直接选择实际程序"))?,
        _ => return Err(invalid("无法核验 CodeAgent 的 current.json")),
    };
    let actual = checked_binary(&candidate)?;
    if !actual.starts_with(&root) {
        return Err(invalid("CodeAgent 程序不在安装目录内"));
    }
    Ok(actual)
}

#[cfg(test)]
#[path = "install_tests.rs"]
mod tests;
