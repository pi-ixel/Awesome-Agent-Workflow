//! 发现记录来自本机受管子进程或运维指定文件。两种来源共用身份检查，不接受 WebView 传入的凭据。
use reqwest::Url;
use serde::Deserialize;
use std::{
    fs,
    io::Read,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
};

use super::{Result, invalid};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    base_url: String,
    token: String,
    pid: u32,
    version: String,
    config_dir: PathBuf,
}

#[derive(PartialEq)]
pub(super) struct Discovery {
    pub base: Url,
    pub token: String,
    pub version: String,
    pub pid: u32,
    address: SocketAddr,
    binary: PathBuf,
    config: PathBuf,
}

pub(super) fn canonical_dir(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() || !path.is_dir() {
        return Err(invalid("CodeAgent 配置目录必须是已存在的绝对路径"));
    }
    path.canonicalize()
        .map_err(|_| invalid("无法核验 CodeAgent 配置目录"))
}

pub(super) fn load(path: &Path, binary: &str, config: Option<&str>) -> Result<Discovery> {
    if !path.is_absolute() || !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err(invalid("CodeAgent 发现文件必须是绝对路径下的普通文件"));
    }
    let file = fs::File::open(path).map_err(|_| invalid("无法读取 CodeAgent 发现文件"))?;
    let meta = file
        .metadata()
        .map_err(|_| invalid("无法核验 CodeAgent 发现文件"))?;
    if !meta.is_file() || meta.len() > 16384 {
        return Err(invalid("CodeAgent 发现文件无效"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o077 != 0 {
            return Err(invalid("CodeAgent 发现文件不能向其他用户开放"));
        }
    }
    let record: Manifest = serde_json::from_reader(file.take(16385))
        .map_err(|_| invalid("CodeAgent 发现文件缺少有效的进程、版本、配置或凭据"))?;
    validate(record, binary, config)
}

#[derive(Deserialize)]
struct Ready {
    base_url: String,
    auth: Auth,
    pid: u32,
    version: String,
}

#[derive(Deserialize)]
struct Auth {
    scheme: String,
    token: String,
}

// serve 会先发送组件就绪事件，只有最终事件可用来建立连接。原始行和错误详情均不出宿主。
pub(super) fn ready(
    line: &[u8],
    child: u32,
    binary: &str,
    config: &str,
) -> Result<Option<Discovery>> {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(line) else {
        return Ok(None);
    };
    if value["type"] != "codeagent.server.ready" {
        return Ok(None);
    }
    let ready: Ready = serde_json::from_value(value)
        .map_err(|_| invalid("CodeAgent 就绪信息缺少地址、凭据、进程或版本"))?;
    if ready.pid != child {
        return Err(invalid("CodeAgent 就绪进程与实际子进程不一致"));
    }
    if !ready.auth.scheme.eq_ignore_ascii_case("bearer") {
        return Err(invalid("CodeAgent 服务不支持 Bearer 认证"));
    }
    let mut record = validate(
        Manifest {
            base_url: ready.base_url,
            token: ready.auth.token,
            pid: ready.pid,
            version: ready.version,
            config_dir: config.into(),
        },
        binary,
        Some(config),
    )?;
    // 1.2616.01 的就绪地址只有 origin。若服务已声明 API 路径，保留它，避免重复拼接。
    if record.base.path() == "/" {
        record.base.set_path("/api/v2");
    }
    Ok(Some(record))
}

fn validate(record: Manifest, binary: &str, config: Option<&str>) -> Result<Discovery> {
    let base = Url::parse(&record.base_url).map_err(|_| invalid("无效的 CodeAgent 服务地址"))?;
    let ip = base
        .host_str()
        .and_then(|s| s.trim_matches(['[', ']']).parse::<IpAddr>().ok());
    let Some(ip) = ip.filter(|ip| ip.is_loopback()) else {
        return Err(invalid("CodeAgent 仅允许本机回环 IP 地址"));
    };
    if base.scheme() != "http"
        || !base.username().is_empty()
        || base.password().is_some()
        || base.query().is_some()
        || base.fragment().is_some()
        || base.port() == Some(0)
        || record.pid == 0
        || record.token.is_empty()
        || !record.token.bytes().all(|c| c.is_ascii_graphic())
        || record.version.trim().is_empty()
        || record.version.len() > 128
        || record.version.contains(&record.token)
        || binary.trim().is_empty()
    {
        return Err(invalid("CodeAgent 服务地址或身份信息无效"));
    }
    let address = SocketAddr::new(ip, base.port_or_known_default().unwrap_or_default());
    let actual = process_image(record.pid)
        .and_then(|path| path.canonicalize().ok())
        .ok_or_else(|| invalid("无法核验本机 CodeAgent 服务进程"))?;
    let expected_config = validate_selection(&actual, &record.config_dir, binary, config)?;
    Ok(Discovery {
        base,
        token: record.token,
        version: record.version,
        pid: record.pid,
        address,
        binary: actual,
        config: expected_config,
    })
}

pub(super) fn validate_selection(
    actual: &Path,
    config_dir: &Path,
    binary: &str,
    config: Option<&str>,
) -> Result<PathBuf> {
    let expected_config = canonical_dir(config_dir)?;
    if let Some(config) = config
        && canonical_dir(Path::new(config))? != expected_config
    {
        return Err(invalid("本机 CodeAgent 服务的配置目录不匹配"));
    }
    let path = Path::new(binary);
    let matches = if path.is_absolute() {
        path.canonicalize().is_ok_and(|p| p == actual)
    } else {
        let name = actual.file_name().unwrap_or_default().to_string_lossy();
        if cfg!(windows) {
            name.eq_ignore_ascii_case(binary) || name.eq_ignore_ascii_case(&format!("{binary}.exe"))
        } else {
            name == binary
        }
    };
    if !matches {
        return Err(invalid("CodeAgent 服务进程与选定的可执行文件不匹配"));
    }
    Ok(expected_config)
}

impl Discovery {
    pub fn config_directory(&self) -> String {
        crate::panel_files::display_path(&self.config)
    }

    // 每次发送凭据之前检查监听者，防止服务退出后把凭据交给复用端口的进程。
    pub fn check_listener(&self) -> Result<()> {
        if !owns_listener(self.pid, self.address) {
            return Err(super::disconnected(
                "本机 CodeAgent 服务已退出或监听端口与发现记录不符",
            ));
        }
        Ok(())
    }
}

#[cfg(windows)]
fn process_image(pid: u32) -> Option<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
        },
    };
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    // 仅查询镜像路径，不向外部进程申请终止或写入权限。
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
        CloseHandle(process);
        (ok != 0).then(|| PathBuf::from(OsString::from_wide(&path[..len as usize])))
    }
}

#[cfg(windows)]
fn owns_listener(pid: u32, address: SocketAddr) -> bool {
    use windows_sys::Win32::{
        Foundation::ERROR_INSUFFICIENT_BUFFER,
        NetworkManagement::IpHelper::{
            GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
            TCP_TABLE_OWNER_PID_LISTENER,
        },
        Networking::WinSock::{AF_INET, AF_INET6},
    };
    let family = if address.is_ipv4() { AF_INET } else { AF_INET6 };
    let mut buf = vec![0u32; 1024];
    // Win32 表以 DWORD 行数开头，IPv4、IPv6 行均为 DWORD 对齐，端口按网络字节序存放。
    for _ in 0..3 {
        let mut size = (buf.len() * 4) as u32;
        let error = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut size,
                0,
                family.into(),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if error == ERROR_INSUFFICIENT_BUFFER && size < 16 * 1024 * 1024 {
            buf.resize((size as usize).div_ceil(4), 0);
            continue;
        }
        if error != 0 {
            return false;
        }
        let rows = buf[0] as usize;
        let port = address.port().to_be() as u32;
        match address.ip() {
            IpAddr::V4(ip) => {
                if rows > (buf.len() - 1) * 4 / size_of::<MIB_TCPROW_OWNER_PID>() {
                    return false;
                }
                let table = unsafe {
                    std::slice::from_raw_parts(
                        buf[1..].as_ptr().cast::<MIB_TCPROW_OWNER_PID>(),
                        rows,
                    )
                };
                return table.iter().any(|row| {
                    row.dwOwningPid == pid
                        && row.dwLocalPort == port
                        && row.dwLocalAddr.to_ne_bytes() == ip.octets()
                });
            }
            IpAddr::V6(ip) => {
                if rows > (buf.len() - 1) * 4 / size_of::<MIB_TCP6ROW_OWNER_PID>() {
                    return false;
                }
                let table = unsafe {
                    std::slice::from_raw_parts(
                        buf[1..].as_ptr().cast::<MIB_TCP6ROW_OWNER_PID>(),
                        rows,
                    )
                };
                return table.iter().any(|row| {
                    row.dwOwningPid == pid
                        && row.dwLocalPort == port
                        && row.ucLocalAddr == ip.octets()
                });
            }
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn process_image(pid: u32) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(target_os = "linux")]
fn owns_listener(pid: u32, address: SocketAddr) -> bool {
    let (table, ip) = match address.ip() {
        IpAddr::V4(ip) => ("tcp", format!("{:08X}", u32::from_ne_bytes(ip.octets()))),
        IpAddr::V6(ip) => (
            "tcp6",
            ip.octets()
                .chunks_exact(4)
                .map(|part| format!("{:08X}", u32::from_ne_bytes(part.try_into().unwrap())))
                .collect::<String>(),
        ),
    };
    let endpoint = format!("{ip}:{:04X}", address.port());
    let Ok(sockets) = fs::read_to_string(format!("/proc/{pid}/net/{table}")) else {
        return false;
    };
    sockets.lines().any(|line| {
        let row: Vec<_> = line.split_ascii_whitespace().collect();
        if row.len() < 10 || row[1] != endpoint || row[3] != "0A" {
            return false;
        }
        let inode = PathBuf::from(format!("socket:[{}]", row[9]));
        fs::read_dir(format!("/proc/{pid}/fd")).is_ok_and(|mut files| {
            files.any(|f| f.is_ok_and(|f| fs::read_link(f.path()).is_ok_and(|p| p == inode)))
        })
    })
}

#[cfg(target_os = "macos")]
fn process_image(pid: u32) -> Option<PathBuf> {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    unsafe extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut u8, size: u32) -> i32;
    }
    let mut path = vec![0u8; 4096];
    let len = unsafe { proc_pidpath(pid.try_into().ok()?, path.as_mut_ptr(), path.len() as u32) };
    if len <= 0 {
        return None;
    }
    path.truncate(len as usize);
    Some(PathBuf::from(OsString::from_vec(path)))
}

#[cfg(target_os = "macos")]
fn owns_listener(pid: u32, address: SocketAddr) -> bool {
    std::process::Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            "-a",
            "-p",
            &pid.to_string(),
            "-iTCP",
            "-sTCP:LISTEN",
            "-Fn",
        ])
        .output()
        .is_ok_and(|o| {
            o.status.success()
                && String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .any(|l| l == format!("n{address}"))
        })
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn process_image(_: u32) -> Option<PathBuf> {
    None
}
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn owns_listener(_: u32, _: SocketAddr) -> bool {
    false
}
