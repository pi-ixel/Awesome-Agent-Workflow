use super::*;
use std::{
    fs::{self, File},
    io::{Read, Write},
};
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    schema: u8,
    kind: String,
    engine: String,
    version: String,
    files: Vec<Entry>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    name: String,
    size: u64,
    sha256: String,
}

fn group(env: &Envelope, key: &str) -> Result<Group> {
    let g: Group =
        serde_json::from_slice(&verified_bytes(env, key)?).map_err(|_| "资源格式错误")?;
    let names: &[&str] = match g.kind.as_str() {
        "dictionary" => &["dictionary.json"],
        "model" => &["tinyasr/zh.tzf", "tinyasr/silero_vad.onnx"],
        _ => return Err("不支持该资源类型".into()),
    };
    let version = Version::parse(&g.version).map_err(|_| "无效资源版本")?;
    if g.schema != 1
        || g.engine
            != if g.kind == "model" {
                "tinyasr-zh-1"
            } else {
                "sensevoice-1"
            }
        || !version.pre.is_empty()
        || !version.build.is_empty()
        || version < Version::new(1, 0, 0)
        || names.len() != g.files.len()
        || g.files.iter().zip(names).any(|(f, name)| {
            f.name != *name
                || f.size == 0
                || f.size
                    > if g.kind == "model" {
                        MAX_PACKAGE
                    } else {
                        1024 * 1024
                    }
                || f.sha256.len() != 64
                || !f.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err("资源版本或文件不兼容，请获取正式资源包".into());
    }
    Ok(g)
}

fn io(e: std::io::Error) -> String {
    format!("语音资源读写失败：{e}")
}
fn object(root: &Path, g: &Group) -> PathBuf {
    root.join(if g.kind == "model" {
        "models/tinyasr-zh"
    } else {
        "dictionaries"
    })
    .join(
        g.files
            .iter()
            .map(|f| f.sha256.as_str())
            .collect::<String>(),
    )
}

fn dictionary(path: &Path) -> Result<()> {
    let rules: Vec<std::collections::BTreeMap<String, String>> =
        serde_json::from_slice(&fs::read(path).map_err(io)?).map_err(|_| "词典解析失败")?;
    let mut seen = std::collections::HashSet::new();
    if rules.is_empty()
        || rules.len() > 2048
        || rules.iter().any(|r| {
            !r.contains_key("from")
                || !r.contains_key("to")
                || !seen.insert((&r["from"], r.get("context")))
                || r.iter().any(|(k, v)| {
                    !matches!(k.as_str(), "from" | "to" | "context" | "exclude")
                        || v.trim().is_empty()
                        || v.len() > 128
                        || !v
                            .chars()
                            .all(|c| c.is_alphanumeric() || " .+-_".contains(c))
                })
        })
    {
        return Err("词典含冲突或不支持的规则".into());
    }
    Ok(())
}

fn snapshot(root: &Path, name: &str) -> Result<Vec<Envelope>> {
    let path = root.join(name);
    if !path.try_exists().map_err(io)? {
        return Ok(vec![]);
    }
    if fs::metadata(&path).map_err(io)?.len() > MAX_METADATA as u64 {
        return Err("资源清单过大".into());
    }
    serde_json::from_slice(&fs::read(path).map_err(io)?).map_err(|_| "资源清单损坏".into())
}
fn save(root: &Path, name: &str, items: &[Envelope]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(io)?;
    serde_json::to_writer(&mut file, items).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(io)?;
    file.persist(root.join(name)).map_err(|e| io(e.error))?;
    Ok(())
}

fn transfer(source: &mut impl Read, target: &mut impl Write, file: &Entry) -> Result<()> {
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    let mut left = file.size;
    while left > 0 {
        let n = buf.len().min(left as usize);
        source.read_exact(&mut buf[..n]).map_err(io)?;
        hash.update(&buf[..n]);
        target.write_all(&buf[..n]).map_err(io)?;
        left -= n as u64;
    }
    if format!("{:x}", hash.finalize()) != file.sha256 {
        return Err("资源内容损坏，请重新获取官方资源包".into());
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn import(path: &Path, root: &Path, key: &str, commit: bool) -> Result<String> {
    import_checked(path, root, key, commit, None)
}
// 只在读取既有快照时忽略已签名的旧模型。直接导入仍执行新引擎的严格白名单。
// 保留旧文件供升级失败时恢复，沿用能被新旧客户端共同验证的词典格式。
fn compatible_snapshot(root: &Path, name: &str, key: &str) -> Result<Vec<Envelope>> {
    let mut compatible = Vec::new();
    for item in snapshot(root, name)? {
        let metadata: Group =
            serde_json::from_slice(&verified_bytes(&item, key)?).map_err(|_| "资源格式错误")?;
        if metadata.kind == "model" && metadata.engine == "sensevoice-1" && metadata.schema == 1 {
            continue;
        }
        compatible.push(item);
    }
    Ok(compatible)
}

fn import_checked(
    path: &Path,
    root: &Path,
    key: &str,
    commit: bool,
    expected: Option<&[u8]>,
) -> Result<String> {
    let mut input = File::open(path).map_err(io)?;
    let mut prefix = [0; 9];
    input.read_exact(&mut prefix).map_err(io)?;
    let len = u32::from_le_bytes(prefix[5..].try_into().unwrap()) as usize;
    if &prefix[..5] != b"AAWR1" || len > MAX_METADATA {
        return Err("无效的资源包".into());
    }
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes).map_err(io)?;
    if expected.is_some_and(|header| header != bytes) {
        return Err("请重新确认资源包".into());
    }
    let items: Vec<Envelope> = serde_json::from_slice(&bytes).map_err(|_| "无效的签名清单")?;
    if !(1..=2).contains(&items.len()) {
        return Err("无效组件数量".into());
    }
    fs::create_dir_all(root).map_err(io)?;
    let _lock = exclusive(root)?;
    let mut next = compatible_snapshot(root, "pending.json", key)?;
    let mut changed = false;
    if next.is_empty() {
        next = compatible_snapshot(root, "current.json", key)?;
    }
    let mut seen = std::collections::HashSet::new();
    let mut staging = Vec::new();
    let mut labels = vec![];
    for env in items {
        let g = group(&env, key)?;
        if !seen.insert(g.kind.clone()) {
            return Err("重复组件".into());
        }
        let mut same = false;
        for (i, old) in next.iter().enumerate() {
            let prior = group(old, key)?;
            if prior.kind == g.kind {
                if Version::parse(&prior.version).unwrap() > Version::parse(&g.version).unwrap()
                    || (prior.version == g.version && object(root, &prior) != object(root, &g))
                {
                    return Err("资源版本过旧或同版本内容冲突".into());
                }
                same = prior.version == g.version;
                next.remove(i);
                break;
            }
        }
        let dest = object(root, &g);
        safe(&dest, root)?;
        fs::create_dir_all(dest.parent().unwrap()).map_err(io)?;
        let intact = dest.exists() && copy_group(root, &g, &mut std::io::sink()).is_ok();
        changed |= !same || !intact;
        let stage = tempfile::tempdir_in(root).map_err(io)?;
        for f in &g.files {
            let dest = stage.path().join(&f.name);
            fs::create_dir_all(dest.parent().unwrap()).map_err(io)?;
            transfer(&mut input, &mut File::create(&dest).map_err(io)?, f)?;
            if g.kind == "dictionary" {
                dictionary(&dest)?;
            }
        }
        labels.push(format!(
            "{} {}",
            if g.kind == "model" {
                "模型"
            } else {
                "编程术语词典"
            },
            g.version
        ));
        if !intact {
            staging.push((stage, dest));
        }
        next.push(env);
    }
    if input.read(&mut [0]).map_err(io)? != 0 {
        return Err("资源包包含未声明内容".into());
    }
    if commit && changed {
        for (stage, dest) in staging {
            if dest.exists() {
                let bad = root.join(format!("damaged-{}", uuid::Uuid::new_v4()));
                fs::rename(&dest, &bad).map_err(io)?;
                if let Err(error) = fs::rename(stage.path(), &dest) {
                    fs::rename(bad, &dest).map_err(io)?;
                    return Err(io(error));
                }
            } else {
                fs::rename(stage.path(), dest).map_err(io)?;
            }
        }
        save(root, "pending.json", &next)?;
    }
    Ok(if !changed {
        "当前资源已是相同版本".into()
    } else {
        labels.join("、")
    })
}

fn copy_group(root: &Path, g: &Group, out: &mut impl Write) -> Result<()> {
    for entry in &g.files {
        let path = object(root, g).join(&entry.name);
        safe(&path, root)?;
        let mut file = File::open(&path).map_err(io)?;
        if file.metadata().map_err(io)?.len() != entry.size {
            return Err("文件长度不匹配".into());
        }
        transfer(&mut file, out, entry)?;
    }
    Ok(())
}
pub(super) fn export(path: &Path, root: &Path, key: &str, kind: &str) -> Result<()> {
    let mut items = vec![];
    for env in compatible_snapshot(root, "current.json", key)? {
        let g = group(&env, key)?;
        if kind == "both" || g.kind == kind {
            items.push(env)
        }
    }
    if items.len() != if kind == "both" { 2 } else { 1 } {
        return Err("缺少已生效的官方签名资源，无法导出".into());
    }
    let header = serde_json::to_vec(&items).map_err(|e| e.to_string())?;
    if path.starts_with(root) {
        return Err("导出位置不能位于语音资源目录中".into());
    }
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("无效路径")?).map_err(io)?;
    file.write_all(b"AAWR1").map_err(io)?;
    file.write_all(&(header.len() as u32).to_le_bytes())
        .map_err(io)?;
    file.write_all(&header).map_err(io)?;
    for item in items {
        copy_group(root, &group(&item, key)?, &mut file)?;
    }
    file.as_file().sync_all().map_err(io)?;
    file.persist(path).map_err(|e| io(e.error))?;
    Ok(())
}

fn exclusive(root: &Path) -> Result<File> {
    try_exclusive(root)?.ok_or_else(|| "另一个语音资源事务正在进行".into())
}
fn try_exclusive(root: &Path) -> Result<Option<File>> {
    let file = File::options()
        .create(true)
        .write(true)
        .read(true)
        .truncate(false)
        .open(root.join("resource.lock"))
        .map_err(io)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(io(e)),
    }
}
pub(super) fn safe(path: &Path, root: &Path) -> Result<()> {
    for parent in path.ancestors() {
        match fs::symlink_metadata(parent) {
            Ok(meta) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err("资源路径含重解析点".into());
                    }
                }
                if meta.is_symlink() {
                    return Err("资源路径含符号链接".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(io(e)),
        }
        if parent == root {
            return Ok(());
        }
    }
    Err("资源路径越界".into())
}
fn store() -> Result<PathBuf> {
    let path = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("未找到本机资源目录")?)
        .join(if cfg!(debug_assertions) {
            "AAW Desktop Dev"
        } else {
            "AAW Desktop"
        })
        .join("resources");
    fs::create_dir_all(&path).map_err(io)?;
    Ok(path)
}

fn configure(
    cmd: &mut std::process::Command,
    root: &Path,
    items: &[Envelope],
    verify: bool,
    key: &str,
) -> Result<bool> {
    let mut model = false;
    cmd.env_remove("AAW_DICTIONARY");
    for item in items {
        let g = group(item, key)?;
        if verify || g.kind == "dictionary" {
            copy_group(root, &g, &mut std::io::sink())?;
        }
        if g.kind == "dictionary" {
            let path = object(root, &g).join("dictionary.json");
            dictionary(&path)?;
            cmd.env("AAW_DICTIONARY", path);
        } else {
            model = true;
            cmd.current_dir(object(root, &g));
        }
    }
    Ok(model)
}
pub(crate) fn prepare(cmd: &mut std::process::Command) -> Result<()> {
    prepare_in(cmd, &store()?, public_key())
}

fn probe_group(cmd: &std::process::Command, root: &Path, item: &Envelope, key: &str) -> Result<()> {
    let mut probe = std::process::Command::new(cmd.get_program());
    probe.current_dir(cmd.get_current_dir().ok_or("语音程序目录不可用")?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        probe.creation_flags(0x08000000);
    }
    let model = configure(&mut probe, root, std::slice::from_ref(item), true, key)?;
    let mut child = probe
        .arg("--probe")
        .arg(if model { "model" } else { "dictionary" })
        .spawn()
        .map_err(io)?;
    for _ in 0..300 {
        if let Some(status) = child.try_wait().map_err(io)? {
            return if status.success() {
                Ok(())
            } else {
                Err("语音自检失败".into())
            };
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("语音自检超时".into())
}

fn model_revision(root: &Path, g: &Group) -> Result<String> {
    let mut rev = String::new();
    for entry in &g.files {
        let path = object(root, g).join(&entry.name);
        safe(&path, root)?;
        rev.push_str(&entry.sha256);
        rev.push_str(&cache_revision(&fs::metadata(path).map_err(io)?)?);
    }
    Ok(rev)
}

fn position(items: &[Envelope], kind: &str, key: &str) -> Result<Option<usize>> {
    for (i, item) in items.iter().enumerate() {
        if group(item, key)?.kind == kind {
            return Ok(Some(i));
        }
    }
    Ok(None)
}

fn prepare_in(cmd: &mut std::process::Command, root: &Path, key: &str) -> Result<()> {
    let Some(_lock) = try_exclusive(root)? else {
        // 后台写入时只读原子发布的当前快照，待激活项留给下一次启动。
        return configure(
            cmd,
            root,
            &compatible_snapshot(root, "current.json", key)?,
            false,
            key,
        )
        .map(|_| ());
    };
    let pending = compatible_snapshot(root, "pending.json", key)?;
    let mut current = compatible_snapshot(root, "current.json", key)?;
    let mut previous = compatible_snapshot(root, "previous.json", key)?;
    let mut failed = compatible_snapshot(root, "failed.json", key)?;
    let revision = root.join("model.revision");
    let mut model_checked = false;
    let mut changed = false;
    for kind in ["model", "dictionary"] {
        let idx = position(&current, kind, key)?;
        let active = idx.map(|i| current[i].clone());
        let candidate = position(&pending, kind, key)?.map(|i| pending[i].clone());
        let same = candidate.as_ref().map(|e| &e.payload) == active.as_ref().map(|e| &e.payload);
        let repair = if let Some(ref item) = active {
            let g = group(item, key)?;
            if kind == "model" {
                !model_revision(root, &g)
                    .is_ok_and(|rev| fs::read_to_string(&revision).ok() == Some(rev))
            } else {
                copy_group(root, &g, &mut std::io::sink()).is_err()
            }
        } else {
            false
        };
        let Some(item) = candidate
            .filter(|_| !same || repair)
            .or_else(|| active.clone().filter(|_| repair))
        else {
            continue;
        };
        let prior = position(&previous, kind, key)?;
        if let Some(i) = position(&failed, kind, key)? {
            failed.remove(i);
        }
        if probe_group(cmd, root, &item, key).is_ok() {
            model_checked |= kind == "model";
            if active.as_ref().map(|e| &e.payload) != Some(&item.payload) {
                if let Some(i) = prior {
                    previous.remove(i);
                }
                if let Some(i) = idx {
                    previous.push(current.remove(i));
                }
                current.push(item);
            }
        } else {
            let bad_active = active.as_ref().map(|e| &e.payload) == Some(&item.payload);
            failed.push(item);
            let rechecked = repair
                && !bad_active
                && probe_group(cmd, root, &current[idx.unwrap()], key).is_ok();
            model_checked |= kind == "model" && rechecked;
            if bad_active || (repair && !rechecked) {
                current.remove(idx.unwrap());
                if let Some(i) = prior {
                    let old = previous.remove(i);
                    if probe_group(cmd, root, &old, key).is_ok() {
                        model_checked |= kind == "model";
                        current.push(old);
                    }
                }
            }
        }
        changed = true;
    }
    if changed {
        save(root, "previous.json", &previous)?;
        save(root, "failed.json", &failed)?;
        save(root, "current.json", &current)?;
        if model_checked {
            if let Some(i) = position(&current, "model", key)? {
                if let Ok(rev) = model_revision(root, &group(&current[i], key)?) {
                    let _ = fs::write(revision, rev);
                }
            }
        } else if position(&current, "model", key)?.is_none() {
            let _ = fs::remove_file(revision);
        }
    }
    if !pending.is_empty() {
        fs::remove_file(root.join("pending.json")).map_err(io)?;
    }
    configure(cmd, root, &current, false, key)?;
    Ok(())
}

pub(crate) fn worker_failed(dir: &Path) {
    if let Ok(root) = store() {
        if dir.starts_with(root.join("models/tinyasr-zh")) {
            let _ = fs::remove_file(root.join("model.revision"));
        }
    }
}

pub(super) fn repair_plan(root: &Path, key: &str) -> Result<Vec<Envelope>> {
    let mut failed = vec![];
    for env in compatible_snapshot(root, "current.json", key)? {
        let g = group(&env, key)?;
        if copy_group(root, &g, &mut std::io::sink()).is_err() {
            failed.push(env);
        }
    }
    Ok(failed)
}

static REPAIR: Mutex<Option<(String, Vec<Envelope>)>> = Mutex::new(None);
static PREVIEW: Mutex<Option<(String, PathBuf, Vec<u8>)>> = Mutex::new(None);

fn fingerprint(path: &Path) -> Result<Vec<u8>> {
    let mut f = File::open(path).map_err(io)?;
    let mut buf = [0; 9];
    f.read_exact(&mut buf).map_err(io)?;
    let size = u32::from_le_bytes(buf[5..].try_into().unwrap()) as usize;
    if size > MAX_METADATA {
        return Err("无效资源包".into());
    }
    let mut header = vec![0; size];
    f.read_exact(&mut header).map_err(io)?;
    Ok(header)
}

#[tauri::command]
pub async fn voice_resources(
    window: crate::caller_window::CallerWindow,
    action: String,
) -> std::result::Result<String, String> {
    use tauri_plugin_dialog::DialogExt;
    if action == "repair" {
        let (owner, items) = REPAIR.lock().unwrap().take().ok_or("请重新检测")?;
        if owner != window.label() {
            return Err("请在原窗口确认".into());
        }
        let _plan = incremental::reserve(&folder(window.app_handle())?, 0)?;
        let http = client()?;
        let root = store()?;
        for env in items {
            let g = group(&env, public_key())?;
            let url = format!(
                "{REPO}/releases/download/desktop-resources-{}-v{}/{}.aawresource",
                g.kind, g.version, g.kind
            );
            fetch(&http, &root, &url, env)
                .await
                .map_err(|_| "无法修复，请重试或导入同版本官方资源包")?;
        }
        return Ok("已修复，请在下次语音启动时验证".into());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        let root = store()?;
        let key = public_key();
        let dialog = || {
            window
                .dialog()
                .file()
                .set_parent(&*window)
                .add_filter("语音资源包", &["aawresource"])
        };
        match action.as_str() {
            "enable" | "disable" => {
                let marker = root.join("disabled");
                if action == "disable" {
                    fs::write(marker, b"1").map_err(io)?;
                } else if marker.exists() {
                    fs::remove_file(marker).map_err(io)?;
                }
                Ok(String::new())
            }
            "status" | "check" => {
                let mut model = "TinyASR 中文 1.0.0".to_string();
                let mut dictionary = "内置词典 1.0.0".to_string();
                let current = compatible_snapshot(&root, "current.json", key)?;
                for item in &current {
                    let g = group(item, key)?;

                    let label = if g.kind == "model" {
                        &mut model
                    } else {
                        &mut dictionary
                    };
                    *label = format!(
                        "{} {}（{:.2} MiB）",
                        if g.kind == "model" {
                            "TinyASR 中文"
                        } else {
                            "内置词典"
                        },
                        g.version,
                        g.files.iter().map(|f| f.size).sum::<u64>() as f64 / 1048576.
                    );
                }
                if action == "check" {
                    let failed = repair_plan(&root, key)?;
                    if !failed.is_empty() {
                        let mut labels = vec![];
                        for env in &failed {
                            let g = group(env, key)?;
                            let bytes = g.files.iter().map(|f| f.size).sum::<u64>()
                                + 9
                                + serde_json::to_vec(&[env]).unwrap().len() as u64;
                            labels.push(format!(
                                "{} · {:.2} MiB",
                                g.files
                                    .iter()
                                    .map(|f| f.name.as_str())
                                    .collect::<Vec<_>>()
                                    .join("、"),
                                bytes as f64 / 1048576.
                            ));
                        }
                        *REPAIR.lock().unwrap() = Some((window.label().into(), failed));
                        return Ok(format!("repair:{}", labels.join("；")));
                    }
                    let base = incremental::root(window.app_handle())?;
                    for name in ["tinyasr/zh.tzf", "tinyasr/silero_vad.onnx", "aaw-voice.exe"] {
                        if !base.join(name).is_file() {
                            return Err(format!("{name} 缺失，请使用正式安装包修复"));
                        }
                    }
                    let hashes: Digests =
                        serde_json::from_str(BUILTIN).map_err(|_| "内置摘要错误")?;
                    for name in PATHS {
                        let path = base.join(name);
                        let entry = Entry {
                            name: name.into(),
                            size: fs::metadata(&path).map_err(io)?.len(),
                            sha256: hashes[name].clone(),
                        };
                        transfer(
                            &mut File::open(path).map_err(io)?,
                            &mut std::io::sink(),
                            &entry,
                        )
                        .map_err(|_| format!("{name} 校验失败，请使用正式安装包修复"))?;
                    }
                    return Ok("本地模型、运行时和已导入的资源校验通过。".into());
                }
                Ok(format!(
                    "{model} · {dictionary}{}",
                    if root.join("pending.json").exists() {
                        " · 新版资源已就绪，下次启动语音服务时生效"
                    } else {
                        ""
                    }
                ))
            }
            "preview" => {
                let Some(file) = dialog().blocking_pick_file() else {
                    return Ok(String::new());
                };
                let path = file.into_path().map_err(|e| e.to_string())?;
                let header = fingerprint(&path)?;
                let labels = import_checked(&path, &root, key, false, Some(&header))?;
                *PREVIEW.lock().unwrap() = Some((window.label().into(), path, header));
                Ok(labels)
            }
            "import" => {
                let (owner, path, header) =
                    PREVIEW.lock().unwrap().take().ok_or("请重新选择资源包")?;
                if owner != window.label() || header != fingerprint(&path)? {
                    return Err("请选择原资源包".into());
                }
                import_checked(&path, &root, key, true, Some(&header))
            }
            "model" | "dictionary" | "both" => {
                let Some(file) = dialog()
                    .set_file_name("AAW.aawresource")
                    .blocking_save_file()
                else {
                    return Ok(String::new());
                };
                let path = file.into_path().map_err(|e| e.to_string())?;
                if path.extension().and_then(|x| x.to_str()) != Some("aawresource") {
                    return Err("请使用 .aawresource 扩展名".into());
                }
                export(&path, &root, key, &action)?;
                Ok("已导出官方资源".into())
            }
            _ => Err("未知资源操作".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

type Remote = (Version, u64, u64);
static CHANNEL: Mutex<Vec<(&'static str, Remote)>> = Mutex::new(vec![]);
pub(super) fn latest(releases: &[serde_json::Value], kind: &str) -> Option<Remote> {
    releases
        .iter()
        .filter_map(|r| {
            if r["draft"] != false {
                return None;
            }
            let tag = r["tag_name"]
                .as_str()?
                .strip_prefix(&format!("desktop-resources-{kind}-v"))?;
            let version = Version::parse(tag).ok()?;
            if !version.pre.is_empty() || !version.build.is_empty() {
                return None;
            }
            Some((
                version,
                release_asset_id(r, &format!("{kind}.json.sig"))?,
                release_asset_id(r, &format!("{kind}.aawresource"))?,
            ))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
}
pub(super) fn observe(releases: &[serde_json::Value]) {
    *CHANNEL.lock().unwrap() = ["dictionary", "model"]
        .into_iter()
        .filter_map(|kind| latest(releases, kind).map(|r| (kind, r)))
        .collect();
}

async fn receive(
    available: &mut Vec<String>,
    download: bool,
    http: &reqwest::Client,
    root: &Path,
    kind: &str,
    remote: Remote,
    requested: bool,
) -> Result<()> {
    let (version, manifest, artifact) = remote;
    let mut current = Version::new(1, 0, 0);
    for name in ["current.json", "pending.json", "failed.json"] {
        for item in compatible_snapshot(root, name, public_key())? {
            let g = group(&item, public_key())?;
            if g.kind == kind && !(name == "failed.json" && requested) {
                current = current.max(Version::parse(&g.version).unwrap());
            }
        }
    }
    if version <= current {
        return Ok(());
    }
    let bytes = metadata(http, &asset_url(manifest), MAX_METADATA)
        .await
        .map_err(|e| e.to_string())?;
    let env: Envelope = serde_json::from_slice(&bytes).map_err(|_| "无效资源清单")?;
    let g = group(&env, public_key())?;
    if g.kind != kind || g.version != version.to_string() {
        return Err("资源标签与清单版本不一致".into());
    }
    let size = g.files.iter().map(|f| f.size).sum::<u64>()
        + 9
        + serde_json::to_vec(&[&env]).unwrap().len() as u64;
    let label = format!(
        "{} {} · {:.2} MiB",
        if kind == "model" {
            "TinyASR 中文"
        } else {
            "编程术语词典"
        },
        g.version,
        size as f64 / 1048576.
    );
    if !download {
        available.push(label);
        return Ok(());
    }
    if let Err(e) = fetch(http, root, &asset_url(artifact), env).await {
        available.push(label);
        return Err(e);
    }
    Ok(())
}
async fn fetch(http: &reqwest::Client, root: &Path, url: &str, env: Envelope) -> Result<()> {
    let g = group(&env, public_key())?;
    let header = serde_json::to_vec(&[env]).map_err(|e| e.to_string())?;
    let total = g.files.iter().map(|f| f.size).sum::<u64>() + 9 + header.len() as u64;
    incremental::space(root, total * 2)?;
    let mut response = http
        .get(url)
        .header(reqwest::header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .and_then(|resp| resp.error_for_status())
        .map_err(|e| e.to_string())?;
    let tmp = tempfile::NamedTempFile::new_in(root).map_err(io)?;
    let mut output = tokio::fs::File::from_std(tmp.reopen().map_err(io)?);
    let mut remaining = total;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if root.join("disabled").exists() {
            return Err("语音已关闭".into());
        }
        remaining = remaining
            .checked_sub(chunk.len() as u64)
            .ok_or("资源超出签名大小")?;
        output.write_all(&chunk).await.map_err(io)?;
    }
    if remaining != 0 {
        return Err("资源传输不完整".into());
    }
    output.flush().await.map_err(io)?;
    drop(output);
    let dest = root.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        import_checked(tmp.path(), &dest, public_key(), true, Some(&header))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(())
}
pub(super) async fn sync(app: &AppHandle, requested: bool) {
    if !cfg!(feature = "full-offline") || cfg!(debug_assertions) {
        return;
    }
    let channels = CHANNEL.lock().unwrap().clone();
    if channels.is_empty() {
        return;
    }
    let service = app.state::<Updates>();
    let Ok(_local) = service.check.try_lock() else {
        return;
    };
    if service.paused() || service.installing() {
        return;
    }
    let (Ok(http), Ok(root), Ok(cache)) = (client(), store(), folder(app)) else {
        return;
    };
    let Ok(_plan) = incremental::reserve(&cache, 0) else {
        return;
    };
    let mut available = Vec::new();
    let download = requested || service.snapshot.lock().unwrap().preferences.auto_download;
    for (kind, remote) in channels {
        if root.join("disabled").exists() || service.paused() {
            return;
        }
        if service
            .interruptible(receive(
                &mut available,
                download,
                &http,
                &root,
                kind,
                remote,
                requested,
            ))
            .await
            .is_err()
            && requested
        {
            change(app, |s| {
                s.error = Some("语音资源下载未完成，原有资源仍可使用".into())
            });
        }
    }
    change(app, |s| s.voice_updates = available);
}

const BUILTIN: &str = include_str!("../../../services/voice-input/bundled.json");
type Digests<'a> = std::collections::BTreeMap<&'a str, String>;
const PATHS: [&str; 2] = ["tinyasr/zh.tzf", "tinyasr/silero_vad.onnx"];
fn same_file(a: &File, b: &File) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let id = |file: &File| {
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            // SAFETY: 两个已打开文件的句柄保持有效，输出结构位于栈上。
            let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
            (ok != 0 && (info.nFileIndexHigh != 0 || info.nFileIndexLow != 0)).then_some((
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
            ))
        };
        id(a).is_some_and(|v| Some(v) == id(b))
    }
    #[cfg(not(windows))]
    {
        let _ = (a, b);
        false
    }
}

pub(super) fn migrate(app: &Path, root: &Path, digests: &Digests<'_>) -> Result<Vec<PathBuf>> {
    fs::create_dir_all(root).map_err(io)?;
    let _lock = exclusive(root)?;
    let mut paths = vec![];
    let base = root
        .join("models/tinyasr-zh")
        .join(format!("{}{}", digests[PATHS[0]], digests[PATHS[1]]));
    for name in PATHS {
        let dest = base.join(name);
        let source = app.join(name);
        safe(&source, app)?;
        safe(&dest, root)?;
        let file = Entry {
            name: name.to_string(),
            size: fs::metadata(&source).map_err(io)?.len(),
            sha256: digests[name].clone(),
        };
        let mut source_file = File::open(&source).map_err(io)?;
        transfer(&mut source_file, &mut std::io::sink(), &file)
            .map_err(|_| format!("{name} 损坏"))?;
        fs::create_dir_all(dest.parent().unwrap()).map_err(io)?;
        if dest.exists() {
            let mut target = File::open(&dest).map_err(io)?;
            if same_file(&source_file, &target) {
                paths.push(dest);
                continue;
            }
            transfer(&mut target, &mut std::io::sink(), &file)?;
        } else if fs::hard_link(&source, &dest).is_err() {
            // 跨卷时保留已校验的安装路径，避免复制大型模型。
            paths.push(source);
            continue;
        }
        paths.push(dest);
    }
    Ok(paths)
}

fn collect_unused(root: &Path, key: &str, age: Duration) -> Result<()> {
    let _lock = exclusive(root)?;
    let mut live = std::collections::HashSet::new();
    for file in ["current.json", "pending.json", "previous.json"] {
        for item in compatible_snapshot(root, file, key)? {
            live.insert(object(root, &group(&item, key)?));
        }
    }
    let builtin: Digests = serde_json::from_str(BUILTIN).map_err(|_| "内置摘要错误")?;
    live.insert(
        root.join("models/tinyasr-zh")
            .join(format!("{}{}", builtin[PATHS[0]], builtin[PATHS[1]])),
    );
    for (base, len) in [("models/tinyasr-zh", 128), ("dictionaries", 64), ("", 0)] {
        let dir = root.join(base);
        safe(&dir, root)?;
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let owned = if len == 0 {
                name.strip_prefix("damaged-")
                    .is_some_and(|v| uuid::Uuid::parse_str(v).is_ok())
            } else {
                name.len() == len && name.bytes().all(|b| b.is_ascii_hexdigit())
            };
            if !owned || live.contains(&path) || safe(&path, root).is_err() {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_dir()
                || !meta
                    .modified()
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|d| d >= age)
            {
                continue;
            }
            // Delete only the managed data names. Never walk an unknown subtree.
            for file in PATHS.into_iter().chain(["dictionary.json"]) {
                let file = path.join(file);
                if safe(&file, root).is_ok() {
                    let _ = fs::remove_file(file);
                }
            }
            let _ = fs::remove_dir(path.join("tinyasr"));
            let _ = fs::remove_dir(path);
        }
    }
    Ok(())
}

#[test]
fn collection_preserves_unmanaged_directories_and_recent_files() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let stale = root.join("dictionaries").join("a".repeat(64));
    let keep = root.join("dictionaries/user");
    for dir in [&stale, &keep] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("dictionary.json"), "[]").unwrap();
    }
    collect_unused(root, public_key(), Duration::from_secs(604800)).unwrap();
    assert!(stale.exists());
    collect_unused(root, public_key(), Duration::ZERO).unwrap();
    assert!(!stale.exists());
    assert!(keep.join("dictionary.json").exists());
}

pub(super) fn initialize(app: &AppHandle) {
    if cfg!(debug_assertions)
        || !cfg!(feature = "full-offline")
        || installed_location(&app.package_info().name).is_none()
    {
        return;
    }
    let Ok(base) = incremental::root(app) else {
        return;
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(root) = store() else { return };
        let Ok(digests) = serde_json::from_str::<Digests>(BUILTIN) else {
            return;
        };
        let _ = collect_unused(&root, public_key(), Duration::from_secs(7 * 86400));
        let marker = root.join("bundled.json");
        let ids = PATHS
            .iter()
            .map(|name| {
                let meta = fs::metadata(base.join(name)).ok()?;
                Some((name, cache_revision(&meta).ok()?))
            })
            .collect::<Option<Vec<_>>>();
        let Some(ids) = ids else { return };
        let Ok(tag) = serde_json::to_vec(&(BUILTIN, ids)) else {
            return;
        };
        if fs::read(&marker).ok().as_ref() == Some(&tag) {
            return;
        }
        if migrate(&base, &root, &digests).is_ok() {
            let _ = fs::write(marker, tag);
        }
    });
}

#[cfg(all(test, windows))]
#[test]
#[ignore = "需要跨卷的真实模型、临时签名资源包及本机语音程序"]
fn real_resource_roundtrip() {
    use std::process::Command;
    let path = |name| PathBuf::from(std::env::var_os(name).unwrap());
    let fixture = path("AAW_010_FIXTURE");
    let app = path("AAW_010_APP");
    let exe = path("AAW_010_EXE");
    let key = fs::read_to_string(fixture.join("pub")).unwrap();
    let hashes: Digests = serde_json::from_str(BUILTIN).unwrap();
    let tmp = tempfile::tempdir_in(&fixture).unwrap();
    let local = tempfile::tempdir_in(app.parent().unwrap()).unwrap();
    let files = migrate(&app, tmp.path(), &hashes).unwrap();
    assert_eq!(files, PATHS.map(|name| app.join(name)));
    let linked = migrate(&app, local.path(), &hashes).unwrap();
    for (src, dst) in files.iter().zip(linked) {
        let id = |p: &Path| {
            let o = Command::new("fsutil")
                .args(["file", "queryfileid"])
                .arg(p)
                .output()
                .unwrap();
            assert!(o.status.success());
            o.stdout
        };
        assert_ne!(src, &dst);
        assert_eq!(id(src), id(&dst));
    }
    eprintln!("2 cross-volume paths and 2 same-volume IDs verified");
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    let both = tmp.path().join("both");
    let activate = |root: &Path, program: &Path| {
        let mut cmd = Command::new(program);
        cmd.current_dir(&app);
        prepare_in(&mut cmd, root, &key).unwrap();
    };
    for file in ["model1", "dictionary1"] {
        import(&fixture.join(file), &a, &key, true).unwrap();
    }
    assert_eq!(snapshot(&a, "pending.json").unwrap().len(), 2);
    activate(&a, &exe);
    collect_unused(&a, &key, Duration::ZERO).unwrap();
    {
        let _held = exclusive(&a).unwrap();
        let mut read = Command::new(&exe);
        read.current_dir(&app);
        prepare_in(&mut read, &a, &key).unwrap();
        assert!(read.get_current_dir().unwrap().starts_with(&a));
        assert!(read
            .get_envs()
            .any(|(k, v)| k == "AAW_DICTIONARY" && v.is_some()));
    }
    export(&both, &a, &key, "both").unwrap();
    assert!(import(&both, &b, public_key(), true).is_err());
    import(&both, &b, &key, true).unwrap();
    activate(&b, &exe);
    let current = b.join("current.json");
    let original = fs::read(&current).unwrap();
    assert_eq!(original, fs::read(a.join("current.json")).unwrap());
    import(&fixture.join("dictionary2"), &b, &key, true).unwrap();
    activate(&b, &tmp.path().join("missing.exe"));
    let rejected = snapshot(&b, "failed.json").unwrap();
    assert_eq!(rejected.len(), 1);
    assert_eq!(group(&rejected[0], &key).unwrap().kind, "dictionary");
    assert_eq!(original, fs::read(&current).unwrap());
    import(&fixture.join("dictionary2"), &b, &key, true).unwrap();
    activate(&b, &exe);
    let previous = snapshot(&b, "previous.json").unwrap();
    assert_eq!(previous.len(), 1);
    assert_eq!(group(&previous[0], &key).unwrap().version, "1.1.0");
    assert_ne!(original, fs::read(&current).unwrap());
    assert!(import(&fixture.join("dictionary1"), &b, &key, true).is_err());
    import(&fixture.join("model2"), &b, &key, true).unwrap();
    activate(&b, &exe);
    collect_unused(&b, &key, Duration::ZERO).unwrap();
    // A damaged active model must not disable the independent dictionary.
    let entries = snapshot(&b, "current.json").unwrap();
    let model = group(
        &entries[position(&entries, "model", &key).unwrap().unwrap()],
        &key,
    )
    .unwrap();
    assert_eq!(model.version, "1.2.0");
    fs::write(object(&b, &model).join("tinyasr/zh.tzf"), b"broken").unwrap();
    activate(&b, &exe);
    let retained = snapshot(&b, "current.json").unwrap();
    assert_eq!(retained.len(), 2);
    assert_eq!(group(&retained[1], &key).unwrap().version, "1.1.0");
    assert_eq!(group(&retained[0], &key).unwrap().kind, "dictionary");
    assert_eq!(
        group(&snapshot(&b, "failed.json").unwrap()[0], &key)
            .unwrap()
            .kind,
        "model"
    );
    let size = fs::metadata(&both).unwrap().len();
    File::options()
        .write(true)
        .open(&both)
        .unwrap()
        .set_len(size - 1)
        .unwrap();
    assert!(import(&both, &a, &key, true).is_err());
    assert!(!a.join("pending.json").exists());
    assert_eq!(original, fs::read(a.join("current.json")).unwrap());
    import(&fixture.join("model2"), &a, &key, true).unwrap();
    for name in ["pending.json", "current.json"] {
        let items = snapshot(&a, name).unwrap();
        let g = group(
            &items[position(&items, "model", &key).unwrap().unwrap()],
            &key,
        )
        .unwrap();
        fs::write(object(&a, &g).join("tinyasr/zh.tzf"), b"invalid").unwrap();
    }
    activate(&a, &exe);
    assert!(!a.join("model.revision").exists());
    assert!(
        position(&snapshot(&a, "current.json").unwrap(), "model", &key)
            .unwrap()
            .is_none()
    );
}

#[cfg(windows)]
#[test]
fn migration_distinguishes_links_from_copies() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a");
    let b = dir.path().join("b");
    let c = dir.path().join("c");
    fs::write(&a, b"data").unwrap();
    fs::hard_link(&a, &b).unwrap();
    fs::copy(&a, &c).unwrap();
    let source = File::open(a).unwrap();
    assert!(same_file(&source, &File::open(b).unwrap()));
    assert!(!same_file(&source, &File::open(c).unwrap()));
}
