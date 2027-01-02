use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GrantScope {
    Regular,
    All,
}

#[derive(Serialize, Deserialize)]
struct StoredAllowedApps {
    version: u32,
    apps: BTreeMap<String, GrantScope>,
}

pub fn normalize_app_id(process: &str) -> Result<String, String> {
    let normalized = process.trim().replace('\\', "/");
    let normalized = normalized
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_lowercase();
    if normalized.is_empty() {
        return Err("应用标识不能为空".into());
    }
    if normalized.len() > 260 {
        return Err("应用标识过长".into());
    }
    if normalized.chars().any(char::is_control) {
        return Err("应用标识包含控制字符".into());
    }
    Ok(normalized)
}

pub fn allows_app(apps: &std::collections::HashSet<String>, process: &str, level: &str) -> bool {
    if !matches!(level.to_ascii_uppercase().as_str(), "L1" | "L2" | "L3") {
        return false;
    }
    normalize_app_id(process).is_ok_and(|normalized| apps.contains(&normalized))
}

#[derive(Default)]
pub struct AllowedApps {
    path: PathBuf,
    apps: BTreeMap<String, GrantScope>,
}

impl AllowedApps {
    pub fn load(path: PathBuf) -> Result<Self, String> {
        if !path.exists() {
            return Ok(Self {
                path,
                apps: BTreeMap::new(),
            });
        }
        let text = std::fs::read_to_string(&path)
            .map_err(|error| format!("读取应用白名单失败: {error}"))?;
        if let Ok(stored) = serde_json::from_str::<StoredAllowedApps>(&text) {
            return Ok(Self {
                path,
                apps: stored.apps,
            });
        }
        let values: Vec<String> =
            serde_json::from_str(&text).map_err(|error| format!("应用白名单格式无效: {error}"))?;
        let mut apps = BTreeMap::new();
        for value in values {
            apps.insert(normalize_app_id(&value)?, GrantScope::Regular);
        }
        Ok(Self { path, apps })
    }

    pub fn add(&mut self, process: &str) -> Result<(), String> {
        self.add_with_scope(process, GrantScope::All)
    }

    pub fn upgrade(&mut self, process: &str) -> Result<(), String> {
        self.add_with_scope(process, GrantScope::All)
    }

    fn add_with_scope(&mut self, process: &str, scope: GrantScope) -> Result<(), String> {
        let normalized = normalize_app_id(process)?;
        if self.apps.get(&normalized) == Some(&scope) {
            return Ok(());
        }
        let mut next = self.apps.clone();
        next.insert(normalized, scope);
        self.save(&next)?;
        self.apps = next;
        Ok(())
    }

    pub fn remove(&mut self, process: &str) -> Result<(), String> {
        let normalized = normalize_app_id(process)?;
        let mut next = self.apps.clone();
        next.remove(&normalized);
        self.save(&next)?;
        self.apps = next;
        Ok(())
    }

    pub fn contains(&self, process: &str) -> bool {
        normalize_app_id(process).is_ok_and(|normalized| self.apps.contains_key(&normalized))
    }

    pub fn scope_of(&self, process: &str) -> Option<GrantScope> {
        normalize_app_id(process)
            .ok()
            .and_then(|normalized| self.apps.get(&normalized).copied())
    }

    pub fn allows(&self, process: &str, level: &str) -> bool {
        match level.to_ascii_uppercase().as_str() {
            "L1" | "L2" => self.contains(process),
            "L3" => self.scope_of(process) == Some(GrantScope::All),
            _ => false,
        }
    }

    pub fn list(&self) -> Vec<String> {
        self.apps.keys().cloned().collect()
    }

    fn save(&self, apps: &BTreeMap<String, GrantScope>) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("创建应用白名单目录失败: {error}"))?;
        }
        let text = serde_json::to_string_pretty(&StoredAllowedApps {
            version: 2,
            apps: apps.clone(),
        })
        .map_err(|error| format!("应用白名单序列化失败: {error}"))?;
        let temporary = self.path.with_extension("tmp");
        std::fs::write(&temporary, text)
            .map_err(|error| format!("保存应用白名单临时文件失败: {error}"))?;
        if let Err(error) = replace_file(&temporary, &self.path) {
            let _ = std::fs::remove_file(&temporary);
            return Err(error);
        }
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_file(temporary: &Path, target: &Path) -> Result<(), String> {
    std::fs::rename(temporary, target).map_err(|error| format!("原子替换应用白名单失败: {error}"))
}

#[cfg(windows)]
fn replace_file(temporary: &Path, target: &Path) -> Result<(), String> {
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let source: Vec<u16> = temporary
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let destination: Vec<u16> = target
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let succeeded = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if succeeded == 0 {
        return Err(format!(
            "原子替换应用白名单失败，错误码 {}",
            unsafe { windows_sys::Win32::Foundation::GetLastError() }
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_id_normalizes_executable_basename() {
        assert_eq!(
            normalize_app_id("C:/Tools/mspaint.exe").unwrap(),
            "mspaint.exe"
        );
        assert_eq!(
            normalize_app_id("C:\\Tools\\MSPAINT.EXE").unwrap(),
            "mspaint.exe"
        );
    }

    #[test]
    fn app_id_is_trimmed_lowercase_and_nonempty() {
        assert_eq!(
            normalize_app_id("  CalculatorApp.EXE ").unwrap(),
            "calculatorapp.exe"
        );
        assert!(normalize_app_id(" ").is_err());
    }

    #[test]
    fn whitelist_waives_regular_and_high_risk_approvals_but_rejects_unknown_levels() {
        let apps = std::collections::HashSet::from(["calculatorapp.exe".to_string()]);
        assert!(allows_app(&apps, "CalculatorApp.EXE", "L1"));
        assert!(allows_app(&apps, "calculatorapp.exe", "L2"));
        assert!(allows_app(&apps, "calculatorapp.exe", "L3"));
        assert!(!allows_app(&apps, "calculatorapp.exe", "L4"));
        assert!(!allows_app(&apps, "calculatorapp.exe", "unknown"));
        assert!(!allows_app(&apps, "notepad.exe", "L1"));
        assert!(!allows_app(&apps, "", "L1"));
    }

    #[test]
    fn add_reload_and_remove_persist_allowed_apps() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("allowed-apps.json");
        let mut apps = AllowedApps::load(path.clone()).unwrap();
        apps.add("CalculatorApp.EXE").unwrap();
        apps.add("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")
            .unwrap();
        assert_eq!(apps.list().len(), 2);
        assert!(apps.contains("calculatorapp.exe"));

        let reloaded = AllowedApps::load(path.clone()).unwrap();
        assert_eq!(reloaded.list().len(), 2);
        assert!(reloaded.contains("MICROSOFT.WINDOWSCALCULATOR_8WEKYB3D8BBWE!APP"));

        let mut removed = AllowedApps::load(path).unwrap();
        removed.remove("calculatorapp.exe").unwrap();
        assert!(!removed.contains("calculatorapp.exe"));
        assert_eq!(removed.list().len(), 1);
    }

    #[test]
    fn legacy_list_migrates_to_regular_and_upgrades_to_all() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("allowed-apps.json");
        std::fs::write(&path, "[\"mspaint.exe\"]").unwrap();
        let mut apps = AllowedApps::load(path.clone()).unwrap();
        assert_eq!(apps.scope_of("mspaint.exe"), Some(GrantScope::Regular));
        assert!(apps.allows("mspaint.exe", "L2"));
        assert!(!apps.allows("mspaint.exe", "L3"));
        apps.upgrade("mspaint.exe").unwrap();
        let reloaded = AllowedApps::load(path).unwrap();
        assert_eq!(reloaded.scope_of("mspaint.exe"), Some(GrantScope::All));
        assert!(reloaded.allows("mspaint.exe", "L3"));
    }

    #[test]
    fn invalid_identifiers_and_duplicate_grants_fail_closed() {
        assert!(normalize_app_id("bad\nname.exe").is_err());
        assert!(normalize_app_id("bad\0name.exe").is_err());
        let temporary = tempfile::tempdir().unwrap();
        let mut apps = AllowedApps::load(temporary.path().join("allowed-apps.json")).unwrap();
        apps.add("C:/Tools/MSPAINT.EXE").unwrap();
        apps.add("mspaint.exe").unwrap();
        assert_eq!(apps.list(), vec!["mspaint.exe".to_string()]);
    }

    #[test]
    fn corrupt_files_return_errors_without_creating_grants() {
        let temporary = tempfile::tempdir().unwrap();
        for (index, content) in [
            "{not-json",
            "{\"version\":2,\"apps\":{\"mspaint.exe\":\"owner\"}}",
        ]
        .into_iter()
        .enumerate()
        {
            let path = temporary.path().join(format!("corrupt-{index}.json"));
            std::fs::write(&path, content).unwrap();
            let error = AllowedApps::load(path).err().expect("损坏文件必须返回错误");
            assert!(
                error.contains("格式无效") || error.contains("读取"),
                "{error}"
            );
        }
    }

    #[test]
    fn write_failure_does_not_update_memory_or_replace_existing_data() {
        let temporary = tempfile::tempdir().unwrap();
        let blocker = temporary.path().join("blocker");
        std::fs::write(&blocker, "keep").unwrap();
        let mut apps = AllowedApps::load(blocker.join("allowed-apps.json")).unwrap();
        let error = apps.add("mspaint.exe").unwrap_err();
        assert!(error.contains("目录"), "{error}");
        assert!(apps.list().is_empty());
        assert_eq!(std::fs::read_to_string(blocker).unwrap(), "keep");
    }

    #[cfg(windows)]
    #[test]
    fn atomic_replace_failure_preserves_original_file_and_memory() {
        use std::os::windows::fs::OpenOptionsExt;
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("allowed-apps.json");
        let original = "[\"mspaint.exe\"]";
        std::fs::write(&path, original).unwrap();
        let mut apps = AllowedApps::load(path.clone()).unwrap();
        let _locked = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        let error = apps.add("notepad.exe").unwrap_err();
        assert!(error.contains("原子替换"), "{error}");
        assert_eq!(apps.list(), vec!["mspaint.exe".to_string()]);
        drop(_locked);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert!(!path.with_extension("tmp").exists());
    }

    #[test]
    fn concurrent_additions_preserve_both_apps_on_disk() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("allowed-apps.json");
        let apps = std::sync::Arc::new(std::sync::Mutex::new(
            AllowedApps::load(path.clone()).unwrap(),
        ));
        let mut workers = Vec::new();
        for process in ["mspaint.exe", "notepad.exe"] {
            let apps = apps.clone();
            workers.push(std::thread::spawn(move || {
                apps.lock().unwrap().add(process).unwrap();
            }));
        }
        for worker in workers {
            worker.join().unwrap();
        }
        let reloaded = AllowedApps::load(path).unwrap();
        assert_eq!(
            reloaded.list(),
            vec!["mspaint.exe".to_string(), "notepad.exe".to_string()]
        );
    }
}
