//! 会话文字的本机索引：从会话记录里提取出的轮次，按文件的修改时间和大小失效。
//!
//! - 只是缓存：可以随时删掉，按原始记录重建；打不开时照样能查，只是慢；
//! - 匹配规则不在这里，查得到查不到和没有索引时完全一样。
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};

/// 提取的内容或格式变了就加一，旧的自动作废。
const VERSION: i64 = 1;

pub(crate) struct SessionIndex(Option<Mutex<Connection>>);

fn open(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(2))?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=OFF;
         CREATE TABLE IF NOT EXISTS entry (
           path TEXT PRIMARY KEY, mtime INTEGER NOT NULL, size INTEGER NOT NULL,
           version INTEGER NOT NULL, data BLOB NOT NULL
         );",
    )?;
    Ok(db)
}

impl SessionIndex {
    pub(crate) fn open(data: &Path) -> Self {
        let directory = data.join("runtime");
        let path = directory.join("session-index.sqlite");
        let db = std::fs::create_dir_all(&directory)
            .ok()
            .and_then(|()| {
                open(&path).ok().or_else(|| {
                    // 坏了就重建。
                    let _ = std::fs::remove_file(&path);
                    open(&path).ok()
                })
            })
            .map(Mutex::new);
        Self(db)
    }

    /// 文件没变时取出上次提取的内容。
    pub(crate) fn get<T: DeserializeOwned>(&self, path: &Path, stamp: (u64, u64)) -> Option<T> {
        let db = self.0.as_ref()?.lock().ok()?;
        let data: Vec<u8> = db
            .prepare_cached(
                "SELECT data FROM entry WHERE path=?1 AND mtime=?2 AND size=?3 AND version=?4",
            )
            .and_then(|mut statement| {
                statement
                    .query_row(
                        params![
                            path.to_string_lossy(),
                            stamp.0 as i64,
                            stamp.1 as i64,
                            VERSION
                        ],
                        |row| row.get(0),
                    )
                    .optional()
            })
            .ok()??;
        drop(db);
        serde_json::from_slice(&data).ok()
    }

    pub(crate) fn put<T: Serialize>(&self, path: &Path, stamp: (u64, u64), value: &T) {
        let Some(db) = self.0.as_ref() else { return };
        let Ok(data) = serde_json::to_vec(value) else {
            return;
        };
        let Ok(db) = db.lock() else { return };
        let _ = db
            .prepare_cached(
                "INSERT OR REPLACE INTO entry(path, mtime, size, version, data) VALUES(?1, ?2, ?3, ?4, ?5)",
            )
            .and_then(|mut statement| {
                statement.execute(params![
                    path.to_string_lossy(),
                    stamp.0 as i64,
                    stamp.1 as i64,
                    VERSION,
                    data
                ])
            });
    }

    /// 清掉文件已经不在的。
    pub(crate) fn prune(&self) {
        let Some(db) = self.0.as_ref() else { return };
        let Ok(db) = db.lock() else { return };
        let paths: Vec<String> = db
            .prepare("SELECT path FROM entry")
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| row.get(0))?
                    .collect::<rusqlite::Result<_>>()
            })
            .unwrap_or_default();
        for path in paths {
            if !Path::new(&path).exists() {
                let _ = db.execute("DELETE FROM entry WHERE path=?1", params![path]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_files_are_read_again_and_broken_files_rebuilt() {
        let data = std::env::temp_dir().join(format!("aaw-session-index-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let path = data.join("a.json");
        let index = SessionIndex::open(&data);
        assert_eq!(index.get::<Vec<u8>>(&path, (1, 2)), None);
        index.put(&path, (1, 2), &vec![7_u8]);
        assert_eq!(index.get::<Vec<u8>>(&path, (1, 2)), Some(vec![7]));
        assert_eq!(index.get::<Vec<u8>>(&path, (1, 3)), None);
        index.prune();
        assert_eq!(index.get::<Vec<u8>>(&path, (1, 2)), None);
        drop(index);
        for name in ["", "-wal", "-shm"] {
            let _ = std::fs::write(
                data.join(format!("runtime/session-index.sqlite{name}")),
                "not a database, long enough to look like a header.....",
            );
        }
        let index = SessionIndex::open(&data);
        index.put(&path, (1, 2), &1);
        assert_eq!(index.get::<i32>(&path, (1, 2)), Some(1));
        drop(index);
        let _ = std::fs::remove_dir_all(&data);
    }
}
