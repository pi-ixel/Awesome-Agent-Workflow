//! 事件的落盘与去重。事件先写进这里再处理，AAW 中途退出也不会丢。
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use serde_json::Value;

/// 每个任务最多记多少个已见过的 id；超过后丢掉最久没出现的。
const SEEN_LIMIT: i64 = 5_000;
/// 每个任务保留多少条处理过的事件，供页面标“已处理”。
const DONE_LIMIT: i64 = 200;

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub data: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingEvent {
    pub seq: i64,
    pub task_id: String,
    pub title: String,
    pub data: Value,
    pub at: i64,
    /// 这个任务一共有几条在等，含这一条。
    pub waiting: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    pub title: String,
    pub is_event: bool,
}

pub struct Store(Connection);

fn text(error: rusqlite::Error) -> String {
    format!("事件记录读写失败：{error}")
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        Self::prepare(Connection::open(path).map_err(text)?)
    }

    fn prepare(db: Connection) -> Result<Self, String> {
        db.busy_timeout(Duration::from_secs(3)).map_err(text)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS armed (task TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS seen (
               task TEXT NOT NULL, item TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(task, item)
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS event (
               seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, item TEXT NOT NULL,
               title TEXT NOT NULL, data TEXT, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS event_task ON event(task, done, seq);
             CREATE TABLE IF NOT EXISTS secret (task TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID;",
        )
        .map_err(text)?;
        Ok(Self(db))
    }

    /// 收下一批内容，返回新事件数。`armed_at` 变了（刚启用或改过来源）时，
    /// 这一批只记为已见，不触发。
    pub fn ingest(
        &mut self,
        task: &str,
        armed_at: Option<i64>,
        items: &[Item],
        now: i64,
    ) -> Result<usize, String> {
        // 绝大多数检查没有新内容，先只读判断，不开写事务。
        let is_baseline = match armed_at {
            None => false,
            Some(at) => self.needs_baseline(task, at)?,
        };
        if !is_baseline && !self.has_unseen(task, items)? {
            return Ok(0);
        }
        let tx = self.0.transaction().map_err(text)?;
        let mut added = 0;
        for item in items {
            let is_new = tx
                .prepare_cached("INSERT OR IGNORE INTO seen(task, item, at) VALUES(?1, ?2, ?3)")
                .and_then(|mut statement| statement.execute(params![task, item.id, now]))
                .map_err(text)?
                == 1;
            if is_new && !is_baseline {
                tx.prepare_cached("INSERT INTO event(task, item, title, data, at) VALUES(?1, ?2, ?3, ?4, ?5)")
                    .and_then(|mut statement| {
                        statement.execute(params![task, item.id, item.title, item.data.to_string(), now])
                    })
                    .map_err(text)?;
                added += 1;
            }
        }
        if let Some(at) = armed_at {
            tx.execute("INSERT OR REPLACE INTO armed(task, at) VALUES(?1, ?2)", params![task, at])
                .map_err(text)?;
        }
        prune(&tx, task, items, now)?;
        tx.commit().map_err(text)?;
        Ok(added)
    }

    pub fn needs_baseline(&self, task: &str, armed_at: i64) -> Result<bool, String> {
        Ok(self.armed(task)? != Some(armed_at))
    }

    fn armed(&self, task: &str) -> Result<Option<i64>, String> {
        self.0
            .prepare_cached("SELECT at FROM armed WHERE task = ?1")
            .and_then(|mut statement| statement.query_row([task], |row| row.get(0)).optional())
            .map_err(text)
    }

    fn has_unseen(&self, task: &str, items: &[Item]) -> Result<bool, String> {
        for item in items {
            if !self.is_seen(task, &item.id)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// 每个任务最早的一条，和它一共有多少条在等；一个任务积得再多也不挡住别的。
    pub fn pending(&self) -> Result<Vec<PendingEvent>, String> {
        let mut statement = self
            .0
            .prepare_cached(
                "SELECT event.seq, event.task, event.title, event.data, event.at, head.waiting
                 FROM (SELECT MIN(seq) AS seq, COUNT(*) AS waiting FROM event WHERE done = 0 GROUP BY task) AS head
                 JOIN event ON event.seq = head.seq ORDER BY event.seq",
            )
            .map_err(text)?;
        let rows = statement
            .query_map([], |row| {
                let data: Option<String> = row.get(3)?;
                Ok(PendingEvent {
                    seq: row.get(0)?,
                    task_id: row.get(1)?,
                    title: row.get(2)?,
                    data: data.and_then(|data| serde_json::from_str(&data).ok()).unwrap_or_default(),
                    at: row.get(4)?,
                    waiting: row.get(5)?,
                })
            })
            .map_err(text)?;
        rows.collect::<Result<_, _>>().map_err(text)
    }

    #[cfg(test)]
    pub fn waiting_titles(&self) -> Vec<String> {
        let mut statement = self.0.prepare("SELECT title FROM event WHERE done = 0 ORDER BY seq").unwrap();
        statement.query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
    }

    pub fn is_seen(&self, task: &str, item: &str) -> Result<bool, String> {
        self.0
            .prepare_cached("SELECT 1 FROM seen WHERE task = ?1 AND item = ?2")
            .and_then(|mut statement| statement.exists(params![task, item]))
            .map_err(text)
    }

    pub fn finish(&mut self, seqs: &[i64]) -> Result<(), String> {
        let tx = self.0.transaction().map_err(text)?;
        for seq in seqs {
            // 正文已经交给 Agent，会话里有完整记录，这里不再留一份。
            tx.execute("UPDATE event SET done = 1, data = NULL WHERE seq = ?1", [seq]).map_err(text)?;
        }
        tx.execute(
            "DELETE FROM event WHERE done = 1 AND seq IN (
               SELECT seq FROM (SELECT seq, ROW_NUMBER() OVER (PARTITION BY task ORDER BY seq DESC) AS place
                 FROM event WHERE done = 1) WHERE place > ?1)",
            [DONE_LIMIT],
        )
        .map_err(text)?;
        tx.commit().map_err(text)
    }

    /// 放弃一个任务还没处理的事件。
    pub fn discard(&self, task: &str) -> Result<(), String> {
        self.0
            .execute("UPDATE event SET done = 1, data = NULL WHERE task = ?1 AND done = 0", [task])
            .map(|_| ())
            .map_err(text)
    }

    pub fn forget(&mut self, task: &str) -> Result<(), String> {
        let tx = self.0.transaction().map_err(text)?;
        for table in ["armed", "seen", "event", "secret"] {
            tx.execute(&format!("DELETE FROM {table} WHERE task = ?1"), [task]).map_err(text)?;
        }
        tx.commit().map_err(text)
    }

    /// 给读到的内容标上是不是触发过。
    pub fn mark(&self, task: &str, items: &[(String, String)]) -> Result<Vec<Row>, String> {
        let mut statement = self
            .0
            .prepare_cached("SELECT 1 FROM event WHERE task = ?1 AND item = ?2")
            .map_err(text)?;
        items
            .iter()
            .map(|(id, title)| {
                Ok(Row {
                    id: id.clone(),
                    title: title.clone(),
                    is_event: statement.exists(params![task, id]).map_err(text)?,
                })
            })
            .collect()
    }

    pub fn recent(&self, task: &str, limit: usize) -> Result<Vec<Row>, String> {
        let mut statement = self
            .0
            .prepare_cached("SELECT item, title FROM event WHERE task = ?1 ORDER BY seq DESC LIMIT ?2")
            .map_err(text)?;
        let rows = statement
            .query_map(params![task, limit as i64], |row| {
                Ok(Row { id: row.get(0)?, title: row.get(1)?, is_event: true })
            })
            .map_err(text)?;
        rows.collect::<Result<_, _>>().map_err(text)
    }

    pub fn set_secret(&self, task: &str, value: Option<&[u8]>) -> Result<(), String> {
        match value {
            Some(value) => self.0.execute("INSERT OR REPLACE INTO secret(task, value) VALUES(?1, ?2)", params![task, value]),
            None => self.0.execute("DELETE FROM secret WHERE task = ?1", [task]),
        }
        .map(|_| ())
        .map_err(text)
    }

    pub fn secret(&self, task: &str) -> Result<Option<Vec<u8>>, String> {
        self.0
            .query_row("SELECT value FROM secret WHERE task = ?1", [task], |row| row.get(0))
            .optional()
            .map_err(text)
    }
}

/// 只在超出上限时整理；正在返回的这一批先刷新时间，不会被清掉后又当成新的。
fn prune(tx: &Transaction<'_>, task: &str, current: &[Item], now: i64) -> Result<(), String> {
    let count: i64 = tx
        .query_row("SELECT COUNT(*) FROM seen WHERE task = ?1", [task], |row| row.get(0))
        .map_err(text)?;
    if count <= SEEN_LIMIT * 2 {
        return Ok(());
    }
    for item in current {
        tx.execute("UPDATE seen SET at = ?3 WHERE task = ?1 AND item = ?2", params![task, item.id, now + 1])
            .map_err(text)?;
    }
    tx.execute(
        "DELETE FROM seen WHERE task = ?1 AND item NOT IN (
           SELECT item FROM seen WHERE task = ?1 ORDER BY at DESC LIMIT ?2)",
        params![task, SEEN_LIMIT],
    )
    .map(|_| ())
    .map_err(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item(id: &str) -> Item {
        Item { id: id.into(), title: format!("标题 {id}"), data: json!({"id": id}) }
    }

    fn store() -> Store {
        Store::prepare(Connection::open_in_memory().unwrap()).unwrap()
    }

    #[test]
    fn first_batch_is_baseline_then_only_new_items_trigger_once() {
        let mut store = store();
        assert_eq!(store.ingest("t", Some(1), &[item("a"), item("b")], 1).unwrap(), 0);
        assert_eq!(store.ingest("t", Some(1), &[item("a"), item("c")], 2).unwrap(), 1);
        assert_eq!(store.ingest("t", Some(1), &[item("a"), item("c")], 3).unwrap(), 0);
        let pending = store.pending().unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].data, json!({"id": "c"}));
        // 重新启用：停用期间积下的内容不补处理。
        assert_eq!(store.ingest("t", Some(9), &[item("d")], 9).unwrap(), 0);
        assert_eq!(store.ingest("t", Some(9), &[item("d"), item("e")], 10).unwrap(), 1);
    }

    #[test]
    fn an_empty_first_batch_still_sets_the_baseline() {
        let mut store = store();
        assert_eq!(store.ingest("t", Some(1), &[], 1).unwrap(), 0);
        assert_eq!(store.ingest("t", Some(1), &[item("a")], 2).unwrap(), 1);
    }

    #[test]
    fn finished_events_drop_their_body_but_stay_marked() {
        let mut store = store();
        store.ingest("t", None, &[item("a"), item("b")], 1).unwrap();
        store.ingest("other", None, &[item("a")], 2).unwrap();
        let heads: Vec<_> = store.pending().unwrap().into_iter().map(|event| (event.task_id, event.waiting)).collect();
        assert_eq!(heads, [("t".into(), 2), ("other".into(), 1)]);
        store.discard("other").unwrap();
        let seq = store.pending().unwrap()[0].seq;
        store.finish(&[seq]).unwrap();
        assert_eq!(store.waiting_titles(), ["标题 b"]);
        let rows = store.mark("t", &[("a".into(), "甲".into()), ("z".into(), "乙".into())]).unwrap();
        assert!(rows[0].is_event && !rows[1].is_event);
        store.discard("t").unwrap();
        assert!(store.pending().unwrap().is_empty());
        store.forget("t").unwrap();
        assert!(store.recent("t", 5).unwrap().is_empty());
    }

    #[test]
    fn events_survive_reopening() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("nested/events.sqlite");
        Store::open(&path).unwrap().ingest("t", None, &[item("a")], 1).unwrap();
        assert_eq!(Store::open(&path).unwrap().pending().unwrap()[0].task_id, "t");
    }

    #[test]
    fn pruning_never_forgets_items_still_being_returned() {
        let mut store = store();
        let kept = item("一直在列表里");
        store.ingest("t", None, std::slice::from_ref(&kept), 0).unwrap();
        for batch in 0..11 {
            let mut items: Vec<_> = (0..1_000).map(|index| item(&format!("{batch}-{index}"))).collect();
            items.push(kept.clone());
            store.ingest("t", None, &items, batch + 1).unwrap();
        }
        assert_eq!(store.ingest("t", None, &[kept], 99).unwrap(), 0);
    }
}
