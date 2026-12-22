//! 工具库目录：已装工具、它们生效的设置、启动器条目。
//!
//! # 为什么读 `preferences.json` 而不是另建一份索引
//!
//! 工具的清单与用户设置存在主程序的配置里（`aaw-desktop.personal-tools.v1`），
//! 那是**唯一真源**：工具中心改一次设置，启动器下一次唤起就该看到新值。再造
//! 一份索引，两份迟早不一致——用户会遇到"工具中心里改了、工具打开还是旧值"。
//!
//! # 双重编码
//!
//! `preferences.json` 的值是 **JSON 字符串**（前端 `JSON.stringify` 后写进去），
//! 不是对象。直接当对象取字段永远拿到 `None`，表现是"设置全是默认值"。这里
//! 统一走 `decode()`，两种形态都认。

use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use super::manifest::ToolManifest;
use super::store::ToolStore;

/// 一条已安装的工具记录。
pub struct LibraryEntry {
    pub tool: ToolManifest,
    /// 清单原文。有些工具能装但读不出完整结构时，界面仍要能显示名字。
    pub raw: Value,
    /// 生效的设置：默认值打底，用户存过的覆盖上来。
    pub settings: Map<String, Value>,
    pub dir: Option<String>,
    pub last_opened: i64,
}

pub struct Library {
    pub owner: Option<String>,
    pub signed_in: bool,
    pub theme: String,
    pub entries: Vec<LibraryEntry>,
    /// 读不出来但确实装着的工具（占位，保住 id 与名字）。绝不静默丢弃。
    pub broken: Vec<Value>,
}

/// `preferences.json` 里的一项可能是字符串（正常）也可能是对象（老版本/测试）。
pub(super) fn decode(value: Option<&Value>) -> Option<Value> {
    match value? {
        Value::String(text) => serde_json::from_str(text).ok(),
        other => Some(other.clone()),
    }
}

pub(super) fn owner_of(preferences: &Value) -> Option<String> {
    let auth = decode(preferences.get("aaw-desktop.auth.v1"))?;
    let id = auth.get("user")?.get("id")?.as_str()?;
    if id.trim().is_empty() {
        return None;
    }
    Some(
        auth.get("toolLibraryOwner")
            .and_then(Value::as_str)
            .filter(|owner| !owner.trim().is_empty())
            .unwrap_or(id)
            .to_owned(),
    )
}

/// 主窗外观。`warm` 是浅色主题的名字（与 `catalog.mjs` 同一口径）。
pub fn theme_of(preferences: &Value) -> String {
    let settings = decode(preferences.get("aaw-desktop.settings.v1"));
    match settings.as_ref().and_then(|value| value.get("theme")).and_then(Value::as_str) {
        Some("warm") => "warm".into(),
        _ => "dark".into(),
    }
}

fn settings_of(raw: &Value) -> Map<String, Value> {
    raw.get("settings").and_then(Value::as_object).cloned().unwrap_or_default()
}

/// 合并设置：默认值打底，用户值覆盖。
///
/// 只接受与默认值**同类型**的用户值。类型不符的旧数据（例如把 number 存成了
/// `"2"`）直接忽略——宁可退回默认值，也不要把 `"2"` 交给工具去做算术。
pub fn merge_settings(defaults: Map<String, Value>, stored: &Map<String, Value>) -> Map<String, Value> {
    let mut merged = defaults;
    for (key, value) in stored {
        let Some(current) = merged.get(key) else { continue };
        let same_type = matches!(
            (current, value),
            (Value::String(_), Value::String(_))
                | (Value::Bool(_), Value::Bool(_))
                | (Value::Number(_), Value::Number(_))
        );
        if same_type {
            merged.insert(key.clone(), value.clone());
        }
    }
    merged
}

/// 一次唤起只读一次最近使用记录，避免为每个工具重复读盘和解析整份文件。
fn recent_snapshot(store: &ToolStore) -> Value {
    let path = store.storage_root().join("configuration").join("tools-recent.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn read(store: &ToolStore) -> Result<Library, String> {
    let preferences = store.preferences()?;
    let theme = theme_of(&preferences);
    let Some(owner) = owner_of(&preferences) else {
        return Ok(Library { owner: None, signed_in: false, theme, entries: Vec::new(), broken: Vec::new() });
    };

    let library = decode(preferences.get("aaw-desktop.personal-tools.v1"))
        .unwrap_or_else(|| json!({}));
    let items = library
        .get(format!("user:{owner}"))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();

    let recent = recent_snapshot(store);
    let mut entries = Vec::with_capacity(items.len());
    let mut broken = Vec::new();
    for item in items {
        let package = item.get("package").cloned().unwrap_or(Value::Null);
        let tool_dir = item.get("dir").and_then(Value::as_str).map(str::to_string);
        let tool = match super::manifest::from_value(&package) {
            Ok(tool) => tool,
            Err(_) => {
                if let Some(id) = package.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) {
                    broken.push(json!({
                        "id": id,
                        "name": package.get("name").and_then(Value::as_str).unwrap_or("无法读取的工具"),
                    }));
                }
                continue;
            }
        };
        let stored = settings_of(item);
        let settings = merge_settings(tool.settings_defaults(), &stored);
        let recent_at = recent
            .get(format!("{owner}/{}", tool.id))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let last_opened = item
            .get("lastOpened")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .max(recent_at);
        entries.push(LibraryEntry { tool, raw: package, settings, dir: tool_dir, last_opened });
    }
    // 最近用过的在前；同分按名字排，避免每次唤起重排。
    entries.sort_by(|a, b| b.last_opened.cmp(&a.last_opened).then_with(|| a.tool.name.cmp(&b.tool.name)));
    Ok(Library { owner: Some(owner), signed_in: true, theme, entries, broken })
}

static LAUNCHER_PREFERENCES_WRITE: Mutex<()> = Mutex::new(());

/// 启动器自己的偏好：固定项、最近项、快捷键。
pub struct LauncherStore {
    path: std::path::PathBuf,
}

impl LauncherStore {
    pub fn new(store: &ToolStore) -> Self {
        Self { path: store.storage_root().join("launcher-settings.json") }
    }

    pub fn read(&self) -> Value {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_else(|| json!({}))
    }

    fn update(&self, apply: impl FnOnce(&mut Map<String, Value>)) -> Result<(), String> {
        let _writer = LAUNCHER_PREFERENCES_WRITE.lock().map_err(|error| error.to_string())?;
        let mut current = self.read().as_object().cloned().unwrap_or_default();
        apply(&mut current);
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let contents = serde_json::to_vec(&current).map_err(|error| error.to_string())?;
        let temp = super::unique_temp(&self.path);
        let result = std::fs::write(&temp, contents).and_then(|()| std::fs::rename(&temp, &self.path));
        if result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        result.map_err(|error| error.to_string())
    }

    pub fn shortcut(&self) -> String {
        self.read()
            .get("shortcut")
            .and_then(Value::as_str)
            .unwrap_or("Alt+Space")
            .to_string()
    }

    pub fn set_shortcut(&self, value: &str) -> Result<(), String> {
        self.update(|current| {
            current.insert("shortcut".into(), json!(value));
        })
    }

    pub fn edge_preference(&self) -> super::launcher::EdgePreference {
        self.read()
            .get("edge")
            .and_then(|edge| serde_json::from_value::<super::launcher::EdgePreference>(edge.clone()).ok())
            .unwrap_or_default()
            .normalized()
    }

    pub fn set_edge_preference(&self, preference: super::launcher::EdgePreference) -> Result<(), String> {
        self.update(|current| {
            current.insert("edge".into(), json!(preference));
        })
    }

    /// `users[owner] = { pinned: [...], dockOrder: [...], recent: {...} }`
    pub(super) fn user(&self, owner: &str) -> Value {
        self.read()
            .get("users")
            .and_then(|users| users.get(owner))
            .cloned()
            .unwrap_or_else(|| json!({}))
    }

    fn update_user(&self, owner: &str, apply: impl FnOnce(&mut Map<String, Value>)) -> Result<(), String> {
        self.update(|current| {
            let mut users = current.remove("users").and_then(|value| value.as_object().cloned()).unwrap_or_default();
            let mut user = users.remove(owner).and_then(|value| value.as_object().cloned()).unwrap_or_default();
            apply(&mut user);
            users.insert(owner.to_string(), Value::Object(user));
            current.insert("users".into(), Value::Object(users));
        })
    }

    fn index_order(ids: Vec<String>) -> HashMap<String, i64> {
        let mut order = HashMap::new();
        for (index, id) in ids.into_iter().enumerate() {
            order.entry(id).or_insert(index as i64);
        }
        order
    }

    pub(super) fn pin_order(user: &Value) -> HashMap<String, i64> {
        Self::index_order(Self::pinned_ids(user.get("pinned")))
    }

    pub(super) fn dock_order(user: &Value) -> HashMap<String, i64> {
        let ids = user.get("dockOrder").and_then(Value::as_array);
        Self::index_order(ids.into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect())
    }

    /// 只接受当前目录的完整排列。置顶区和其余图标一起落盘，避免只保存半次拖动。
    pub(super) fn set_dock_order(&self, library: &Library, ids: &[String], pinned_count: usize) -> Result<(), String> {
        let mut remaining: HashSet<_> = library.entries.iter()
            .map(|entry| format!("personal:{}", entry.tool.id))
            .chain(["builtin:aaw".into(), "builtin:tools".into()])
            .collect();
        if pinned_count > ids.len() || ids.len() != remaining.len() || !ids.iter().all(|id| remaining.remove(id)) {
            return Err("工具列表已变化，请重新打开工具栏后再排序。".into());
        }
        self.update_user(library.owner.as_deref().unwrap_or("guest"), |user| {
            user.insert("pinned".into(), json!(&ids[..pinned_count]));
            user.insert("dockOrder".into(), json!(ids));
        })
    }

    fn pinned_ids(value: Option<&Value>) -> Vec<String> {
        value
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_else(|| vec!["builtin:aaw".into(), "builtin:tools".into()])
    }

    pub fn set_pinned(&self, owner: &str, id: &str, pinned: bool) -> Result<(), String> {
        self.update_user(owner, |user| {
            let mut ids = Self::pinned_ids(user.get("pinned"));
            ids.retain(|item| item != id);
            if pinned {
                ids.push(id.to_string());
            }
            user.insert("pinned".into(), json!(ids));
        })
    }

    pub fn touch(&self, owner: &str, id: &str) -> Result<(), String> {
        self.update_user(owner, |user| {
            let mut recent = user.remove("recent").and_then(|value| value.as_object().cloned()).unwrap_or_default();
            recent.insert(id.to_string(), json!(now_ms()));
            user.insert("recent".into(), Value::Object(recent));
        })
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

/// 字形：清单的 `icon` 优先，缺省取名称首字。与主窗 `toolGlyph` 同一规则。
pub fn glyph_of(tool: &ToolManifest) -> String {
    let icon = tool.icon.trim();
    if !icon.is_empty() {
        return icon.chars().take(2).collect();
    }
    tool.name.trim().chars().next().map(|ch| ch.to_uppercase().collect::<String>()).unwrap_or_else(|| "?".into())
}

/// 色板序号 0–3。与 `mark.ts` / `tone.mjs` 同一算法（按码位求和取模）。
pub fn tone_of(id: &str) -> u8 {
    (id.chars().map(|ch| ch as u32).sum::<u32>() % 4) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_catalog_merges_recent_use_and_pin_order_for_the_current_owner() {
        let root = tempfile::tempdir().unwrap();
        let tools = ToolStore::new(root.path());
        let config = root.path().join("configuration");
        std::fs::create_dir_all(&config).unwrap();
        let items: Vec<_> = (0..500).map(|index| json!({
            "package": { "id": format!("tool-{index}"), "name": format!("工具 {index}") },
            "lastOpened": index,
        })).collect();
        let preferences = json!({
            "aaw-desktop.auth.v1": { "user": { "id": "alice" } },
            "aaw-desktop.personal-tools.v1": { "user:alice": items },
        });
        std::fs::write(config.join("preferences.json"), preferences.to_string()).unwrap();
        std::fs::write(
            config.join("tools-recent.json"),
            r#"{"alice/tool-4":800,"alice/tool-499":2,"bob/tool-5":900}"#,
        ).unwrap();
        let library = read(&tools).unwrap();
        assert_eq!(library.entries.len(), 500);
        assert_eq!(library.entries[0].tool.id, "tool-4");
        assert_eq!(library.entries[1].last_opened, 499);

        let order = LauncherStore::pin_order(&json!({
            "pinned": ["personal:tool-499", "builtin:tools", "personal:tool-499"],
        }));
        assert_eq!(order["personal:tool-499"], 0);
        assert_eq!(order["builtin:tools"], 1);
        assert!(!order.contains_key("personal:tool-4"));
    }

    #[test]
    fn launcher_replaces_legacy_hot_zones_with_the_visible_handle() {
        let root = tempfile::tempdir().unwrap();
        let tools = ToolStore::new(root.path());
        let launcher = LauncherStore::new(&tools);
        launcher.update(|prefs| {
            prefs.insert("edge".into(), json!({
                "enabled": true, "side": "top", "position": 65, "opacity": 72,
                "triggerSpan": 100, "followCursor": true, "delayMs": 550, "cue": false,
            }));
        }).unwrap();
        let mut customized = launcher.edge_preference();
        assert!(customized.enabled);
        assert_eq!(customized.position, 65.0);
        assert_eq!(customized.opacity, 72);
        assert_eq!(customized.length, 320.0);
        customized.position = 72.5;
        customized.length = 263.5;
        launcher.set_edge_preference(customized.clone()).unwrap();
        assert_eq!(launcher.edge_preference(), customized);
        let stored = launcher.read();
        for field in ["triggerSpan", "followCursor", "delayMs", "cue"] {
            assert!(stored["edge"].get(field).is_none());
        }
    }

    #[test]
    fn dock_order_is_atomic_per_owner_and_independent_of_recency() {
        let root = tempfile::tempdir().unwrap();
        let tools = ToolStore::new(root.path());
        let launcher = LauncherStore::new(&tools);
        let mut library = read(&tools).unwrap();
        library.owner = Some("alice".into());
        let ids = vec!["builtin:tools".to_string(), "builtin:aaw".to_string()];
        launcher.set_dock_order(&library, &ids, 1).unwrap();
        launcher.touch("alice", &ids[1]).unwrap();
        let saved = launcher.user("alice");
        assert_eq!(LauncherStore::pin_order(&saved), HashMap::from([(ids[0].clone(), 0)]));
        assert_eq!(LauncherStore::dock_order(&saved)[&ids[1]], 1);
        assert!(LauncherStore::dock_order(&launcher.user("bob")).is_empty());
        assert_eq!(LauncherStore::pin_order(&launcher.user("bob")).len(), 2);
        assert!(launcher.set_dock_order(&library, &ids, 3).is_err());
        assert!(launcher.set_dock_order(&library, &ids[..1], 1).is_err());
        assert!(launcher.set_dock_order(&library, &[ids[1].clone(), ids[1].clone()], 2).is_err());
        assert!(launcher.set_dock_order(&library, &[ids[0].clone(), "personal:stale".into()], 0).is_err());
        assert_eq!(launcher.user("alice"), saved);
        launcher.set_pinned("alice", &ids[1], true).unwrap();
        assert_eq!(LauncherStore::pin_order(&launcher.user("alice"))[&ids[1]], 1);
        assert_eq!(launcher.user("alice")["dockOrder"], json!(ids));
    }

    #[test]
    fn launcher_writes_merge_concurrent_recent_pinned_and_shortcut_changes() {
        let root = tempfile::tempdir().unwrap();
        let tools = ToolStore::new(root.path());
        let launcher = LauncherStore::new(&tools);
        std::thread::scope(|scope| {
            for index in 0..8 {
                let launcher = &launcher;
                scope.spawn(move || {
                    let id = format!("personal:tool-{index}");
                    launcher.touch("owner", &id).unwrap();
                    launcher.set_pinned("owner", &id, true).unwrap();
                });
            }
            scope.spawn(|| launcher.set_shortcut("Ctrl+Shift+F11").unwrap());
        });
        let recent = launcher.user("owner")["recent"].as_object().unwrap().len();
        assert_eq!(recent, 8);
        assert_eq!(LauncherStore::pin_order(&launcher.user("owner")).len(), 10);
        assert_eq!(launcher.shortcut(), "Ctrl+Shift+F11");
    }

    #[test]
    fn launcher_write_failure_removes_its_temporary_file() {
        let root = tempfile::tempdir().unwrap();
        let tools = ToolStore::new(root.path());
        let launcher = LauncherStore::new(&tools);
        std::fs::create_dir(&launcher.path).unwrap();
        assert!(launcher.set_shortcut("Ctrl+Shift+F11").is_err());
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
        assert!(launcher.path.is_dir());
    }

    #[test]
    fn merged_settings_prefer_user_values_of_the_same_type() {
        let mut defaults = Map::new();
        defaults.insert("indent".into(), json!(2));
        defaults.insert("autoCopy".into(), json!(true));
        let mut stored = Map::new();
        stored.insert("indent".into(), json!(4));
        // 类型不符的旧数据直接忽略：把 "4" 交给工具做算术只会得到 NaN。
        stored.insert("autoCopy".into(), json!("yes"));
        let merged = merge_settings(defaults, &stored);
        assert_eq!(merged.get("indent"), Some(&json!(4)));
        assert_eq!(merged.get("autoCopy"), Some(&json!(true)));
    }

    #[test]
    fn decode_accepts_both_string_and_object() {
        assert_eq!(decode(Some(&json!("{\"a\":1}"))), Some(json!({"a":1})));
        assert_eq!(decode(Some(&json!({"a":1}))), Some(json!({"a":1})));
        assert_eq!(decode(None), None);
    }

    #[test]
    fn glyph_and_tone_match_the_frontend_rules() {
        let mut tool = ToolManifest::default();
        tool.name = "随手记".into();
        assert_eq!(glyph_of(&tool), "随");
        tool.name = "json formatter".into();
        assert_eq!(glyph_of(&tool), "J");
        // 清单声明的 icon 优先，最多两个字符（与 `toolGlyph` 同一规则）。
        tool.icon = "🧮".into();
        assert_eq!(glyph_of(&tool), "🧮");
    }

    /// 与 `tests/plugins/tools/mark.test.ts` 里那张表**必须逐项相同**。
    ///
    /// 配色算法有两份实现（这里是启动器与列表下发的权威值，`mark.ts` 是主窗
    /// 渲染用的），vitest 跑不进 Rust，Rust 也跑不进 vitest。于是各自钉住同一张
    /// 期望表：改算法时两边都得来改，谁漏了谁的测试就红。
    #[test]
    fn tone_table_matches_the_frontend_expectation() {
        let table: [(&str, u8); 8] = [
            ("format-json", 0),
            ("regex-lab", 3),
            ("md-preview", 0),
            ("clipboard-history", 3),
            ("a", 1),
            ("tool.with.dots", 0),
            ("tool-with-dash", 0),
            ("z9", 3),
        ];
        for (id, expected) in table {
            assert_eq!(tone_of(id), expected, "{id}");
        }
    }
}
