//! 监听引擎：每个启用的任务一个异步任务，停用就取消，连同它的进程和文件监听一起收走。
//!
//! 定时来源平时只有一个定时器；文件夹和收件目录由系统通知。读到新内容先落盘，再通知界面。
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use notify::Watcher;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::{Notify, Semaphore};

use super::source::{self, Scope, Source};
use super::store::{Item, Row, Store};

const LOG_LIMIT: usize = 100;
const ROW_LIMIT: usize = 20;
const FAILURES_TO_REPORT: u32 = 3;
/// 同时进行的检查；启动时一批任务一起到点也不会同时拉起一堆进程。
const PARALLEL_READS: usize = 3;
const RETRY_MIN: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(300);
/// 系统通知往往成串到来，合成一次；也留时间给文件写完。
const SETTLE: Duration = Duration::from_millis(800);

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Watch {
    pub task_id: String,
    pub cwd: String,
    /// 启用或改来源的时间；变了就重新认定哪些是已有内容。
    pub armed_at: i64,
    pub source: Source,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub task_id: String,
    pub is_checking: bool,
    /// 上次检查完成的时间；一直监听的来源是开始监听的时间。
    pub last_at: Option<i64>,
    pub next_at: Option<i64>,
    /// 连续几次没成功后才有；恢复后清掉。
    pub problem: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LogLine {
    pub at: i64,
    pub text: String,
    pub tone: &'static str,
}

pub enum Signal {
    Status(Status),
    /// 有新事件落盘了。
    Events,
}

#[derive(Default)]
struct Live {
    status: Status,
    failures: u32,
    log: VecDeque<LogLine>,
    /// 最近一次读到的内容；一直监听的来源没有。
    rows: Option<Vec<(String, String)>>,
}

struct Task {
    watch: Watch,
    wake: Arc<Notify>,
    handle: tokio::task::AbortHandle,
}

impl Drop for Task {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

pub struct Engine {
    store: Mutex<Store>,
    live: Mutex<HashMap<String, Live>>,
    reads: Semaphore,
    scripts: PathBuf,
    inbox: PathBuf,
    signal: Box<dyn Fn(Signal) + Send + Sync>,
    secret: Box<dyn Fn(&[u8]) -> Result<String, String> + Send + Sync>,
}

#[derive(Default)]
pub struct Tasks(Mutex<HashMap<String, Task>>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl Tasks {
    /// 与启用中的任务对齐：没变的不动，改了的重启，少了的停掉。
    pub fn sync(&self, engine: &Arc<Engine>, watches: Vec<Watch>) -> Result<(), String> {
        let mut tasks = lock(&self.0);
        tasks.retain(|id, task| watches.iter().any(|watch| watch.task_id == *id && *watch == task.watch));
        let names: Vec<_> = watches
            .iter()
            .filter_map(|watch| match &watch.source {
                Source::Call { name } => Some(name.as_str()),
                _ => None,
            })
            .collect();
        super::inbox::sync(&engine.inbox, &names).map_err(|error| format!("收件目录不可用：{error}"))?;
        lock(&engine.live).retain(|id, _| watches.iter().any(|watch| watch.task_id == *id));
        for watch in watches {
            if tasks.contains_key(&watch.task_id) {
                continue;
            }
            let wake = Arc::new(Notify::new());
            let handle = tokio::spawn(engine.clone().watch(watch.clone(), wake.clone())).abort_handle();
            tasks.insert(watch.task_id.clone(), Task { watch, wake, handle });
        }
        Ok(())
    }

    /// 马上检查一次。
    pub fn wake(&self, id: &str) -> bool {
        lock(&self.0).get(id).inspect(|task| task.wake.notify_one()).is_some()
    }
}

impl Engine {
    pub fn new(
        store: Store,
        scripts: PathBuf,
        inbox: PathBuf,
        signal: impl Fn(Signal) + Send + Sync + 'static,
        secret: impl Fn(&[u8]) -> Result<String, String> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            store: Mutex::new(store),
            live: Mutex::default(),
            reads: Semaphore::new(PARALLEL_READS),
            scripts,
            inbox,
            signal: Box::new(signal),
            secret: Box::new(secret),
        })
    }

    pub fn store(&self) -> MutexGuard<'_, Store> {
        lock(&self.store)
    }

    pub fn statuses(&self) -> Vec<Status> {
        lock(&self.live).values().map(|live| live.status.clone()).collect()
    }

    pub fn view(&self, id: &str) -> Result<(Vec<Row>, Vec<LogLine>), String> {
        let (rows, log) = match lock(&self.live).get(id) {
            Some(live) => (live.rows.clone(), live.log.iter().cloned().collect()),
            None => (None, vec![]),
        };
        let store = self.store();
        let rows = match rows {
            Some(rows) => store.mark(id, &rows)?,
            None => store.recent(id, ROW_LIMIT)?,
        };
        Ok((rows, log))
    }

    pub fn header(&self, id: &str) -> Result<Option<String>, String> {
        let value = self.store().secret(id)?;
        value.map(|value| (self.secret)(&value)).transpose()
    }

    pub async fn read(&self, id: &str, source: &Source, cwd: &str, header: Option<&str>) -> Result<Vec<Item>, String> {
        let _permit = self.reads.acquire().await.map_err(|error| error.to_string())?;
        let scope = Scope { cwd, header, script_file: self.scripts.join(format!("{id}.ps1")) };
        source::read(source, &scope).await
    }

    fn update(&self, id: &str, change: impl FnOnce(&mut Live)) {
        let status = {
            let mut live = lock(&self.live);
            let entry = live.entry(id.to_owned()).or_default();
            entry.status.task_id = id.to_owned();
            let before = entry.status.clone();
            change(entry);
            (before != entry.status).then(|| entry.status.clone())
        };
        if let Some(status) = status {
            (self.signal)(Signal::Status(status));
        }
    }

    fn ingest(&self, watch: &Watch, items: &[Item], has_baseline: bool) -> Result<usize, String> {
        let armed_at = has_baseline.then_some(watch.armed_at);
        let added = self.store().ingest(&watch.task_id, armed_at, items, now())?;
        if added > 0 {
            (self.signal)(Signal::Events);
        }
        Ok(added)
    }

    fn succeeded(&self, watch: &Watch, items: Option<&[Item]>, added: usize, next: Option<Duration>) {
        self.update(&watch.task_id, |live| {
            let is_recovered = live.status.problem.take().is_some();
            live.failures = 0;
            live.status.is_checking = false;
            live.status.last_at = Some(now());
            live.status.next_at = next.map(|wait| now() + wait.as_millis() as i64);
            if let Some(items) = items {
                live.rows = Some(items.iter().take(ROW_LIMIT).map(|item| (item.id.clone(), item.title.clone())).collect());
            }
            if is_recovered {
                live.push("已恢复", "info");
            }
            if added > 0 {
                live.push(format!("收到 {added} 条新内容"), "event");
            } else if let Some(items) = items {
                live.push(format!("读到 {} 条，没有新的", items.len()), "info");
            }
        });
    }

    fn failed(&self, watch: &Watch, reason: String, next: Duration) {
        self.update(&watch.task_id, |live| {
            live.failures += 1;
            live.status.is_checking = false;
            live.status.last_at = Some(now());
            live.status.next_at = Some(now() + next.as_millis() as i64);
            // 偶尔断一次网不打扰人，连着几次才算问题；之后仍按间隔重试，好了自动恢复。
            if live.failures >= FAILURES_TO_REPORT {
                live.status.problem = Some(reason.clone());
            }
            live.push(reason, "error");
        });
    }

    async fn watch(self: Arc<Self>, watch: Watch, wake: Arc<Notify>) {
        self.update(&watch.task_id, |live| live.push("开始监听", "info"));
        match &watch.source {
            Source::Http { minutes, .. } | Source::Command { minutes, .. } => self.poll(&watch, *minutes, &wake).await,
            Source::Script { minutes, .. } if *minutes > 0 => self.poll(&watch, *minutes, &wake).await,
            Source::Script { script, .. } => self.keep(&watch, || self.stream(&watch, script)).await,
            Source::Folder { folder, pattern } => {
                self.keep(&watch, || self.folder(&watch, Path::new(folder), pattern, &wake)).await
            }
            Source::Call { name } => {
                let folder = self.inbox.join(name);
                self.keep(&watch, || self.calls(&watch, &folder)).await
            }
        }
    }

    async fn poll(&self, watch: &Watch, minutes: u64, wake: &Notify) {
        let interval = Duration::from_secs(minutes.clamp(1, 1440) * 60);
        loop {
            self.update(&watch.task_id, |live| live.status.is_checking = true);
            let result = match self.header(&watch.task_id) {
                Ok(header) => self.read(&watch.task_id, &watch.source, &watch.cwd, header.as_deref()).await,
                Err(error) => Err(error),
            };
            match result.and_then(|items| self.ingest(watch, &items, true).map(|added| (items, added))) {
                Ok((items, added)) => self.succeeded(watch, Some(&items), added, Some(interval)),
                Err(reason) => self.failed(watch, reason, interval),
            }
            tokio::select! {
                _ = tokio::time::sleep(interval) => {}
                _ = wake.notified() => {}
            }
        }
    }

    /// 一直监听的来源断了就重来，间隔逐次加长；稳定过一阵后从头算。
    async fn keep<F: Future<Output = Result<(), String>>>(&self, watch: &Watch, listen: impl Fn() -> F) {
        let mut wait = RETRY_MIN;
        loop {
            let started = tokio::time::Instant::now();
            let reason = listen().await.err().unwrap_or_else(|| "监听自己结束了".into());
            if started.elapsed() > RETRY_MAX {
                wait = RETRY_MIN;
                self.update(&watch.task_id, |live| live.failures = 0);
            }
            self.failed(watch, reason, wait);
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(RETRY_MAX);
        }
    }

    async fn folder(&self, watch: &Watch, folder: &Path, pattern: &str, wake: &Notify) -> Result<(), String> {
        let (_watcher, changed) = observe(folder)?;
        let mut marks = HashMap::new();
        let mut is_first = true;
        loop {
            let (path, wanted) = (folder.to_owned(), pattern.to_owned());
            let files = tokio::task::spawn_blocking(move || source::list_files(&path, &wanted))
                .await
                .map_err(|error| error.to_string())??;
            let is_baseline = self.store().needs_baseline(&watch.task_id, watch.armed_at)?;
            // 只等没见过的文件写完；一直在写的旧文件不会让这里停不下来。
            let mut waiting = HashMap::new();
            let mut items = vec![];
            for file in files {
                if is_baseline || marks.get(&file.item.id) == Some(&file.mark) {
                    items.push(file.item);
                } else if !self.store().is_seen(&watch.task_id, &file.item.id)? {
                    waiting.insert(file.item.id, file.mark);
                }
            }
            marks = waiting;
            let added = self.ingest(watch, &items, true)?;
            if added > 0 || is_first {
                self.succeeded(watch, None, added, None);
                is_first = false;
            }
            if marks.is_empty() {
                tokio::select! {
                    result = changed.wait() => result?,
                    _ = wake.notified() => {}
                }
            }
            tokio::time::sleep(SETTLE).await;
        }
    }

    async fn calls(&self, watch: &Watch, folder: &Path) -> Result<(), String> {
        let (_watcher, changed) = observe(folder)?;
        self.succeeded(watch, None, 0, None);
        loop {
            let found = super::inbox::collect(folder).map_err(|error| format!("收件目录不可用：{error}"))?;
            if found.is_empty() {
                changed.wait().await?;
                continue;
            }
            let items: Vec<_> = found.iter().filter_map(|(_, item)| item.clone()).collect();
            let added = self.ingest(watch, &items, false)?;
            // 落盘之后才删；删到一半退出，下次按 id 认出是处理过的。
            for (path, _) in &found {
                std::fs::remove_file(path).map_err(|error| format!("收件目录不可用：{error}"))?;
            }
            self.succeeded(watch, None, added, None);
        }
    }

    async fn stream(&self, watch: &Watch, script: &str) -> Result<(), String> {
        let scope = Scope {
            cwd: &watch.cwd,
            header: None,
            script_file: self.scripts.join(format!("{}.ps1", watch.task_id)),
        };
        let mut running = source::spawn(source::script_command(script, &scope)?)?;
        let stdout = running.child.stdout.take().ok_or("读不到脚本输出")?;
        let mut stderr = running.child.stderr.take().ok_or("读不到脚本输出")?;
        self.succeeded(watch, None, 0, None);
        let errors = async {
            // 边读边丢，只留结尾；不读的话脚本写满管道会卡住。
            let mut tail = VecDeque::new();
            let mut buffer = [0; 4096];
            while let Ok(size @ 1..) = stderr.read(&mut buffer).await {
                tail.extend(&buffer[..size]);
                let extra = tail.len().saturating_sub(8 * 1024);
                tail.drain(..extra);
            }
            super::mailbox::decode(tail.make_contiguous())
        };
        let lines = async {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut line = vec![];
                let size = (&mut reader)
                    .take(source::OUTPUT_LIMIT)
                    .read_until(b'\n', &mut line)
                    .await
                    .map_err(|error| error.to_string())?;
                if size == 0 {
                    return Ok(());
                }
                match source::parse_items(&super::mailbox::decode(&line), "id") {
                    Ok(items) => {
                        let added = self.ingest(watch, &items, false)?;
                        if added > 0 {
                            self.succeeded(watch, None, added, None);
                        }
                    }
                    // 夹杂的普通输出不影响监听，记下来方便排查。
                    Err(reason) => self.update(&watch.task_id, |live| live.push(reason, "error")),
                }
            }
        };
        let (output, errors): (Result<(), String>, String) = tokio::join!(lines, errors);
        output?;
        let status = running.child.wait().await.map_err(|error| error.to_string())?;
        let reason = super::mailbox::brief(&errors, 300);
        Err(match (reason.is_empty(), status.code()) {
            (false, _) => reason,
            (true, Some(code)) => format!("脚本结束了，退出码 {code}"),
            (true, None) => "脚本被中断".into(),
        })
    }
}

impl Live {
    fn push(&mut self, text: impl Into<String>, tone: &'static str) {
        if self.log.len() == LOG_LIMIT {
            self.log.pop_front();
        }
        self.log.push_back(LogLine { at: now(), text: text.into(), tone });
    }
}

/// 目录变化的通知；多次变化合成一次，监听本身出错时返回原因。
struct Changed {
    notify: Arc<Notify>,
    error: Arc<Mutex<Option<String>>>,
}

impl Changed {
    async fn wait(&self) -> Result<(), String> {
        self.notify.notified().await;
        lock(&self.error).take().map_or(Ok(()), Err)
    }
}

fn observe(folder: &Path) -> Result<(notify::RecommendedWatcher, Changed), String> {
    let changed = Changed { notify: Arc::default(), error: Arc::default() };
    let (notify, error) = (changed.notify.clone(), changed.error.clone());
    let root = folder.to_owned();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        match event {
            Ok(event) if matches!(event.kind, notify::EventKind::Access(_)) => return,
            Ok(_) if root.is_dir() => {}
            Ok(_) => *lock(&error) = Some(format!("找不到文件夹 {}", root.display())),
            Err(reason) => *lock(&error) = Some(format!("文件夹监听中断：{reason}")),
        }
        notify.notify_one();
    })
    .map_err(|error| error.to_string())?;
    watcher.watch(folder, notify::RecursiveMode::NonRecursive).map_err(|error| {
        if folder.is_dir() { format!("无法监听 {}：{error}", folder.display()) } else { format!("找不到文件夹 {}", folder.display()) }
    })?;
    Ok((watcher, changed))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Bench {
        root: tempfile::TempDir,
        engine: Arc<Engine>,
        tasks: Tasks,
    }

    fn bench() -> Bench {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::new(
            Store::open(&root.path().join("events.sqlite")).unwrap(),
            root.path().join("scripts"),
            root.path().join("inbox"),
            |_| {},
            |value| Ok(String::from_utf8_lossy(value).into_owned()),
        );
        Bench { root, engine, tasks: Tasks::default() }
    }

    fn watch(id: &str, source: Source) -> Watch {
        Watch { task_id: id.into(), cwd: String::new(), armed_at: 1, source }
    }

    async fn eventually(what: &str, check: impl Fn() -> bool) {
        for _ in 0..200 {
            if check() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("没有等到：{what}");
    }

    fn titles(engine: &Engine) -> Vec<String> {
        engine.store().waiting_titles()
    }

    fn is_listening(engine: &Engine, id: &str) -> bool {
        lock(&engine.live).get(id).is_some_and(|live| live.status.last_at.is_some())
    }

    #[tokio::test]
    async fn folder_ignores_existing_files_and_reports_new_ones_once() {
        let Bench { root, engine, tasks } = bench();
        let folder = root.path().join("下载");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("旧.csv"), "1").unwrap();
        let source = Source::Folder { folder: folder.to_string_lossy().into(), pattern: "*.csv".into() };
        tasks.sync(&engine, vec![watch("f", source)]).unwrap();
        eventually("开始监听", || is_listening(&engine, "f")).await;
        std::fs::write(folder.join("新.csv"), "1").unwrap();
        std::fs::write(folder.join("无关.txt"), "1").unwrap();
        eventually("新文件", || !titles(&engine).is_empty()).await;
        std::fs::write(folder.join("新.csv"), "改了内容").unwrap();
        tokio::time::sleep(Duration::from_millis(2_000)).await;
        assert_eq!(titles(&engine), ["新.csv"]);
    }

    #[tokio::test]
    async fn calls_are_taken_even_if_they_arrived_before_start() {
        let Bench { root, engine, tasks } = bench();
        let inbox = root.path().join("inbox/build");
        std::fs::create_dir_all(&inbox).unwrap();
        let write = |id: &str| std::fs::write(inbox.join(format!("{id}.json")), format!(r#"{{"title":"{id}"}}"#)).unwrap();
        write("1");
        std::fs::write(inbox.join("2.json"), "坏的").unwrap();
        tasks.sync(&engine, vec![watch("c", Source::Call { name: "build".into() })]).unwrap();
        eventually("启动前的事件", || titles(&engine) == ["1"]).await;
        write("3");
        eventually("新事件", || titles(&engine) == ["1", "3"]).await;
        eventually("清空收件目录", || std::fs::read_dir(&inbox).unwrap().next().is_none()).await;
        tasks.sync(&engine, vec![]).unwrap();
        assert!(!inbox.exists());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_a_script_ends_its_process_tree() {
        let Bench { root, engine, tasks } = bench();
        let pid_file = root.path().join("pid.txt");
        let script = format!(
            "$child = Start-Process ping -ArgumentList '-n','60','127.0.0.1' -NoNewWindow -PassThru -RedirectStandardOutput \"$env:TEMP\\aaw-trigger-test.txt\"\nSet-Content '{}' $child.Id\nWrite-Output '普通输出'\nWrite-Output '{{\"id\":\"1\",\"title\":\"消息\"}}'\nStart-Sleep 60",
            pid_file.display()
        );
        tasks.sync(&engine, vec![watch("s", Source::Script { script, minutes: 0 })]).unwrap();
        eventually("脚本输出", || titles(&engine) == ["消息"]).await;
        let pid: u32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        let is_alive = || {
            let output = std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().unwrap();
            String::from_utf8_lossy(&output.stdout).contains(&pid.to_string())
        };
        assert!(is_alive());
        tasks.sync(&engine, vec![]).unwrap();
        eventually("子进程结束", || !is_alive()).await;
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn unchanged_tasks_keep_running_and_failures_recover() {
        let Bench { root, engine, tasks } = bench();
        let file = root.path().join("list.json");
        let source = Source::Command { command: format!("type \"{}\"", file.display()), key: "id".into(), minutes: 60 };
        let watches = vec![watch("p", source)];
        let failures = |count| {
            let engine = engine.clone();
            move || lock(&engine.live).get("p").is_some_and(|live| live.failures == count)
        };
        tasks.sync(&engine, watches.clone()).unwrap();
        eventually("第一次失败", failures(1)).await;
        // 再次同步同样的任务不会重启，也就不会再检查一次。
        tasks.sync(&engine, watches).unwrap();
        for count in 2..=3 {
            assert!(tasks.wake("p"));
            eventually("继续失败", failures(count)).await;
        }
        assert!(engine.statuses()[0].problem.is_some());
        std::fs::write(&file, r#"[{"id":"a"}]"#).unwrap();
        tasks.wake("p");
        eventually("恢复", || engine.statuses()[0].problem.is_none()).await;
        assert!(titles(&engine).is_empty(), "第一次成功读到的是已有内容");
        std::fs::write(&file, r#"[{"id":"a"},{"id":"b"}]"#).unwrap();
        tasks.wake("p");
        eventually("新内容", || titles(&engine) == ["b"]).await;
        let (rows, _) = engine.view("p").unwrap();
        assert_eq!(rows.iter().map(|row| row.is_event).collect::<Vec<_>>(), [false, true]);
    }
}
