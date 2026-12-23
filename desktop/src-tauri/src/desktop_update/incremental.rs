use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delta {
    schema: u32,
    kind: String,
    version: String,
    platform: String,
    full_sha256: String,
    file_name: String,
    size: u64,
    sha256: String,
    resources: Vec<Resource>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Resource {
    file_name: String,
    size: u64,
    sha256: String,
}

pub(super) struct Plan {
    pub package: Manifest,
    resources: Vec<Resource>,
}

fn valid(hash: &str, size: u64) -> bool {
    (1..=MAX_PACKAGE).contains(&size)
        && hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn plan(full: &Manifest, env: &Envelope, key: &str) -> Result<Plan, String> {
    let d: Delta =
        serde_json::from_slice(&verified_bytes(env, key)?).map_err(|_| "增量清单格式错误")?;
    let names = [
        "model.int8.onnx",
        "tokens.txt",
        "onnxruntime.dll",
        "sherpa-onnx-c-api.dll",
    ];
    if d.schema != 2
        || d.kind != "nsis-delta"
        || d.version != full.version
        || d.platform != full.platform
        || d.full_sha256 != full.sha256
        || d.file_name != format!("AAW-Desktop-{}-windows-x64-delta.exe", full.version)
        || !valid(&d.sha256, d.size)
        || d.size >= full.size
        || d.resources.len() != names.len()
        || names.iter().any(|name| {
            !d.resources
                .iter()
                .any(|r| r.file_name == *name && valid(&r.sha256, r.size))
        })
    {
        return Err("增量清单与目标版本或资源不匹配".into());
    }
    Ok(Plan {
        package: Manifest {
            schema: d.schema,
            kind: d.kind,
            file_name: d.file_name,
            size: d.size,
            installed_size: full
                .installed_size
                .saturating_sub(d.resources.iter().map(|r| r.size).sum::<u64>()),
            sha256: d.sha256,
            ..full.clone()
        },
        resources: d.resources,
    })
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Ready {
    #[serde(flatten)]
    pub full: Envelope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<Envelope>,
}

impl Ready {
    pub fn target(&self, key: &str) -> Result<Manifest, String> {
        let full = verify(&self.full, key)?;
        match &self.delta {
            Some(d) => Ok(plan(&full, d, key)?.package),
            None => Ok(full),
        }
    }

    pub async fn resolve(&self, root: &Path, key: &str) -> Result<Manifest, String> {
        self.inspect(root, key, true).await
    }
    pub async fn inspect(
        &self,
        root: &Path,
        key: &str,
        full_check: bool,
    ) -> Result<Manifest, String> {
        let full = verify(&self.full, key)?;
        let Some(d) = &self.delta else {
            return Ok(full);
        };
        let candidate = plan(&full, d, key)?;
        for r in candidate.resources {
            let sub = match r.file_name.as_str() {
                "model.int8.onnx" | "tokens.txt" => root.join("senseready"),
                _ => root.to_owned(),
            };
            let path = sub.join(&r.file_name);
            for location in [root, sub.as_path(), path.as_path()] {
                let meta = std::fs::symlink_metadata(location).map_err(|_| "本地语音资源缺失")?;
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err("语音路径含重解析点".into());
                    }
                }
                if meta.is_symlink()
                    || (location == path && (!meta.is_file() || meta.len() != r.size))
                {
                    return Err("本地语音资源无效".into());
                }
            }
            if !full_check {
                continue;
            }
            let expected = Manifest {
                size: r.size,
                sha256: r.sha256,
                ..full.clone()
            };
            verify_file(&path, &expected)
                .await
                .map_err(|_| format!("本地语音资源不匹配：{}", r.file_name))?;
        }
        Ok(candidate.package)
    }
}

pub fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("voice-input"))
}

pub async fn discover(http: &reqwest::Client, full: &Manifest) -> Option<Envelope> {
    let url = format!(
        "{REPO}/releases/download/desktop-delta-v{}/desktop-delta.json",
        full.version
    );
    let bytes = metadata(http, &url, MAX_METADATA).await.ok()?;
    let env = serde_json::from_slice(&bytes).ok()?;
    plan(full, &env, public_key()).ok()?;
    Some(env)
}

pub(super) fn reserve(dir: &Path, bytes: u64) -> Result<std::fs::File, String> {
    let lock = std::fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("plan.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock().map_err(|_| "另一进程正在执行更新")?;
    space(dir, bytes)?;
    Ok(lock)
}
pub(super) fn space(dir: &Path, bytes: u64) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let path: Vec<_> = dir.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0;
        // SAFETY: path 是以零结尾的现有目录，free 的生命周期覆盖系统调用。
        if unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                path.as_ptr(),
                &mut free,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err("无法读取更新目录的可用空间".into());
        }
        if free < bytes {
            return Err(format!(
                "磁盘空间不足，还需要 {} MiB，请清理后继续",
                (bytes - free).div_ceil(1048576)
            ));
        }
    }
    Ok(())
}

fn budgets(old: u64, new: u64, largest: u64, download: u64, shared: bool) -> (u64, u64) {
    let reserve = 16 * 1024 * 1024;
    let cache = old.saturating_add(download).saturating_add(reserve);
    let install = new.saturating_add(largest).saturating_add(reserve);
    if shared {
        (cache.saturating_add(install), 0)
    } else {
        (cache, install)
    }
}

#[cfg(windows)]
fn volume(path: &Path) -> Result<Vec<u16>, String> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut mount = vec![0u16; 32768];
    let mut name = vec![0u16; 64];
    // SAFETY: both output buffers are writable for the supplied lengths.
    unsafe {
        use windows_sys::Win32::Storage::FileSystem::{
            GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
        };
        if GetVolumePathNameW(path.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) == 0
            || GetVolumeNameForVolumeMountPointW(
                mount.as_ptr(),
                name.as_mut_ptr(),
                name.len() as u32,
            ) == 0
        {
            return Err("无法识别安装卷".into());
        }
    }
    Ok(name)
}

pub(super) async fn installation_space(
    app: &AppHandle,
    data: &Manifest,
    download: u64,
) -> Result<(), String> {
    let cache = folder(app)?;
    let Some(dest) = installed_location(&app.package_info().name) else {
        return space(&cache, download);
    };
    let delta = data.kind == "nsis-delta";
    let new = data.installed_size;
    tauri::async_runtime::spawn_blocking(move || {
        let mut paths: Vec<_> = [
            "desktop.exe",
            "uninstall.exe",
            "voice-input",
            "workflow-engine",
            "ops-sidecar",
            "presentation",
            "agent-browser",
            "bin",
        ]
        .map(|s| dest.join(s))
        .into();
        let (mut old, mut largest) = (0u64, 0u64);
        while let Some(path) = paths.pop() {
            if delta
                && [
                    "voice-input/senseready/model.int8.onnx",
                    "voice-input/senseready/tokens.txt",
                    "voice-input/onnxruntime.dll",
                    "voice-input/sherpa-onnx-c-api.dll",
                ]
                .iter()
                .any(|p| dest.join(p) == path)
            {
                continue;
            }
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.to_string()),
            };
            #[cfg(windows)]
            if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
                return Err("安装目录含重解析点".into());
            }
            if meta.is_dir() {
                for entry in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
                    paths.push(entry.map_err(|e| e.to_string())?.path());
                }
            } else {
                old = old.saturating_add(meta.len());
                largest = largest.max(meta.len());
            }
        }
        #[cfg(windows)]
        let shared = volume(&dest)? == volume(&cache)?;
        #[cfg(not(windows))]
        let shared = true;
        let (cache_need, install_need) = budgets(
            old,
            if new == 0 { old } else { new },
            largest,
            download,
            shared,
        );
        space(&cache, cache_need)?;
        if !shared {
            space(&dest, install_need)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[test]
fn installation_budget_counts_shared_space_once_and_includes_rollback() {
    let (cache, dest) = budgets(101, 99, 50, 20, false);
    assert_eq!(cache, 121 + 16 * 1048576);
    assert_eq!(dest, 149 + 16 * 1048576);
    assert_eq!(budgets(101, 99, 50, 20, true), (cache + dest, 0));
    assert_eq!(budgets(101, u64::MAX, 50, 20, true), (u64::MAX, 0));
}
