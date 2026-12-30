//! 贴边条每次命中都要核对账号、工具和排序。只复用同一份输入产生的展示数据。

use super::{EdgePreference, ToolStore};
use serde_json::Value;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::path::PathBuf;

#[derive(PartialEq)]
struct Source {
    root: PathBuf,
    versions: [Option<u64>; 3],
}

impl Source {
    fn read(store: &ToolStore) -> Option<Self> {
        let root = store.storage_root();
        // 同一时刻的等长重排也要识别。只留内容指纹，不让整份用户偏好常驻。
        let mut versions = [None; 3];
        for (version, path) in versions.iter_mut().zip([
            "configuration/preferences.json",
            "configuration/tools-recent.json",
            "launcher-settings.json",
        ]) {
            match fs::read(root.join(path)) {
                Ok(bytes) => {
                    let mut hasher = DefaultHasher::new();
                    bytes.hash(&mut hasher);
                    *version = Some(hasher.finish());
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(_) => return None,
            }
        }
        Some(Self { root, versions })
    }
}

pub(super) struct Snapshot {
    pub count: usize,
    pub edge: EdgePreference,
    pub script: String,
}

#[derive(Default)]
pub(super) struct Cache {
    latest: Option<(Option<Source>, Snapshot)>,
}

impl Cache {
    pub fn get(
        &mut self,
        store: &ToolStore,
        build: impl FnOnce() -> Result<Value, String>,
    ) -> Result<&Snapshot, String> {
        let source = Source::read(store);
        if source.is_none() || self.latest.as_ref().is_none_or(|(last, _)| *last != source) {
            self.latest = None;
            let payload = build()?;
            let snapshot = Snapshot {
                count: payload["entries"].as_array().map_or(0, Vec::len),
                // 与页面使用同一份行列和名称设置，避免唤出时重复读盘。
                edge: serde_json::from_value(payload["edge"].clone()).unwrap_or_default(),
                script: format!("window.__launcherRefresh?.({payload})"),
            };
            // 构建期间如果发生切换账号、迁移或写入，下次必须重新读取。
            let stable = source.filter(|before| Source::read(store).as_ref() == Some(before));
            self.latest = Some((stable, snapshot));
        }
        Ok(&self.latest.as_ref().unwrap().1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reuses_only_unchanged_inputs_in_the_same_user_directory() {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join("configuration");
        fs::create_dir(&config).unwrap();
        let store = ToolStore::new(home.path());
        let mut cache = Cache::default();
        let build =
            || Ok(json!({"entries":[{},{}], "edge":{"showNames":true, "columns":2, "rows":3}}));
        let first = cache.get(&store, build).unwrap();
        assert_eq!(first.count, 2);
        assert!(first.edge.show_names);
        assert_eq!(first.edge.columns.zip(first.edge.rows), Some((2, 3)));
        cache
            .get(&store, || panic!("未变化的目录无需重新构建"))
            .unwrap();
        for path in [
            config.join("preferences.json"),
            config.join("tools-recent.json"),
            home.path().join("launcher-settings.json"),
        ] {
            for content in ["[1,2]", "[2,1]"] {
                fs::write(&path, content).unwrap();
                let mut rebuilt = false;
                cache
                    .get(&store, || {
                        rebuilt = true;
                        build()
                    })
                    .unwrap();
                assert!(rebuilt);
            }
            fs::remove_file(path).unwrap();
            cache.get(&store, build).unwrap();
        }
        let other = tempfile::tempdir().unwrap();
        let other_store = ToolStore::new(other.path());
        assert!(cache.get(&other_store, || Err("切换中".into())).is_err());
        let empty = cache
            .get(&other_store, || Ok(json!({"entries":[]})))
            .unwrap();
        assert_eq!(empty.count, 0);
        assert_eq!(empty.edge, EdgePreference::default());
    }
}
