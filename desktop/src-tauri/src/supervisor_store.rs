//! Supervisor 的本机数据库：事项、对话的指向和运行记录，一条一行，单独保存。
//!
//! 内容是前端整理好的 JSON，这里不解释，只按类别、归属、状态和时间取用。
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

const MAX_LIST: usize = 5_000;
const MAX_DOC: usize = 4 * 1024 * 1024;

/// 同一时间只有一处读写；第一次用到时才打开。
static STORE: Mutex<Option<Store>> = Mutex::new(None);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    id: String,
    /// 属于谁，如运行记录属于哪个对话。
    #[serde(default)]
    owner: String,
    #[serde(default)]
    state: String,
    /// 排序用的时间，毫秒。
    at: i64,
    data: Value,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocQuery {
    kind: String,
    id: Option<String>,
    owner: Option<String>,
    state: Option<String>,
    /// 含起点、不含终点。
    from: Option<i64>,
    to: Option<i64>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocPage {
    /// 新的在前。
    docs: Vec<Doc>,
    /// 一共符合多少条。
    total: usize,
}

struct Store(Connection);

fn text(error: rusqlite::Error) -> String {
    format!("Supervisor 的记录读写失败：{error}")
}

impl Store {
    fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let db = Connection::open(path).map_err(text)?;
        db.busy_timeout(Duration::from_secs(3)).map_err(text)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS doc (
               kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, state TEXT NOT NULL,
               at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind, id)
             );
             CREATE INDEX IF NOT EXISTS doc_state ON doc(kind, state, at);
             CREATE INDEX IF NOT EXISTS doc_owner ON doc(kind, owner, at);",
        )
        .map_err(text)?;
        Ok(Self(db))
    }

    /// 一起存下，要么都成，要么都不成。
    fn put(&mut self, kind: &str, docs: &[Doc]) -> Result<(), String> {
        let tx = self.0.transaction().map_err(text)?;
        for doc in docs {
            let data = doc.data.to_string();
            if data.len() > MAX_DOC {
                return Err("内容太长，没有保存".into());
            }
            tx.prepare_cached(
                "INSERT INTO doc(kind, id, owner, state, at, data) VALUES(?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(kind, id) DO UPDATE SET owner=?3, state=?4, at=?5, data=?6",
            )
            .and_then(|mut statement| {
                statement.execute(params![kind, doc.id, doc.owner, doc.state, doc.at, data])
            })
            .map_err(text)?;
        }
        tx.commit().map_err(text)
    }

    fn list(&self, query: &DocQuery) -> Result<DocPage, String> {
        let (filter, values) = filter(query);
        let total: i64 = self
            .0
            .query_row(
                &format!("SELECT count(*) FROM doc WHERE {filter}"),
                params_from_iter(&values),
                |row| row.get(0),
            )
            .map_err(text)?;
        let limit = query.limit.unwrap_or(MAX_LIST).min(MAX_LIST);
        let mut statement = self
            .0
            .prepare_cached(&format!(
                "SELECT id, owner, state, at, data FROM doc WHERE {filter} ORDER BY at DESC, id LIMIT {limit}"
            ))
            .map_err(text)?;
        let rows = statement
            .query_map(params_from_iter(&values), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(text)?;
        let mut docs = Vec::new();
        for row in rows {
            let (id, owner, state, at, data) = row.map_err(text)?;
            // 一条坏了不影响其他的；原样留在库里，不覆盖。
            let Ok(data) = serde_json::from_str(&data) else {
                continue;
            };
            docs.push(Doc {
                id,
                owner,
                state,
                at,
                data,
            });
        }
        Ok(DocPage {
            docs,
            total: usize::try_from(total).unwrap_or(0),
        })
    }

    fn delete(&self, query: &DocQuery) -> Result<usize, String> {
        let (filter, values) = filter(query);
        self.0
            .execute(
                &format!("DELETE FROM doc WHERE {filter}"),
                params_from_iter(&values),
            )
            .map_err(text)
    }
}

fn filter(query: &DocQuery) -> (String, Vec<SqlValue>) {
    let mut filter = String::from("kind = ?");
    let mut values = vec![SqlValue::from(query.kind.clone())];
    let mut add = |clause: &str, value: Option<SqlValue>| {
        if let Some(value) = value {
            filter.push_str(clause);
            values.push(value);
        }
    };
    add(" AND id = ?", query.id.clone().map(SqlValue::from));
    add(" AND owner = ?", query.owner.clone().map(SqlValue::from));
    add(" AND state = ?", query.state.clone().map(SqlValue::from));
    add(" AND at >= ?", query.from.map(SqlValue::from));
    add(" AND at < ?", query.to.map(SqlValue::from));
    (filter, values)
}

async fn with_store<T: Send + 'static>(
    app: &AppHandle,
    run: impl FnOnce(&mut Store) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let path = crate::storage_location::data_dir(app)?
        .join("supervisor-data")
        .join("supervisor.sqlite");
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = STORE.lock().map_err(|error| error.to_string())?;
        if slot.is_none() {
            *slot = Some(Store::open(&path)?);
        }
        run(slot.as_mut().ok_or("Supervisor 的记录没有打开")?)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn supervisor_docs_list(app: AppHandle, query: DocQuery) -> Result<DocPage, String> {
    with_store(&app, move |store| store.list(&query)).await
}

#[tauri::command]
pub async fn supervisor_docs_put(
    app: AppHandle,
    kind: String,
    docs: Vec<Doc>,
) -> Result<(), String> {
    with_store(&app, move |store| store.put(&kind, &docs)).await
}

/// 按条件删除；必须说清删哪一条，或哪段时间之前的。
#[tauri::command]
pub async fn supervisor_docs_delete(app: AppHandle, query: DocQuery) -> Result<usize, String> {
    if query.id.is_none() && query.to.is_none() {
        return Err("没有说明要删除哪些记录".into());
    }
    with_store(&app, move |store| store.delete(&query)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc(id: &str, state: &str, at: i64) -> Doc {
        Doc {
            id: id.into(),
            owner: "main".into(),
            state: state.into(),
            at,
            data: json!({ "title": id }),
        }
    }

    #[test]
    fn keeps_each_doc_on_its_own() {
        let root = std::env::temp_dir().join(format!("aaw-supervisor-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let path = root.join("supervisor.sqlite");
        let mut store = Store::open(&path).unwrap();
        store
            .put("matter", &[doc("a", "open", 1), doc("b", "ended", 2)])
            .unwrap();
        store.put("run", &[doc("a", "", 9)]).unwrap();
        // 同一条再存一次是更新。
        store.put("matter", &[doc("a", "open", 3)]).unwrap();
        drop(store);

        let store = Store::open(&path).unwrap();
        let list = |query: DocQuery| {
            let page = store.list(&query).unwrap();
            (
                page.docs.into_iter().map(|doc| doc.id).collect::<Vec<_>>(),
                page.total,
            )
        };
        let matters = || DocQuery {
            kind: "matter".into(),
            ..Default::default()
        };
        assert_eq!(list(matters()), (vec!["a".into(), "b".into()], 2));
        assert_eq!(
            list(DocQuery {
                state: Some("ended".into()),
                ..matters()
            }),
            (vec!["b".into()], 1)
        );
        assert_eq!(
            list(DocQuery {
                limit: Some(1),
                ..matters()
            }),
            (vec!["a".into()], 2)
        );
        assert_eq!(
            list(DocQuery {
                from: Some(2),
                to: Some(3),
                ..matters()
            }),
            (vec!["b".into()], 1)
        );
        assert_eq!(
            store
                .delete(&DocQuery {
                    to: Some(3),
                    ..matters()
                })
                .unwrap(),
            1
        );
        assert_eq!(list(matters()).1, 1);
        // 坏掉的一条不影响其他的，也不会被删掉。
        store
            .0
            .execute("UPDATE doc SET data = '{' WHERE kind = 'matter'", [])
            .unwrap();
        assert_eq!(list(matters()), (vec![], 1));
        drop(store);
        let _ = std::fs::remove_dir_all(&root);
    }
}
