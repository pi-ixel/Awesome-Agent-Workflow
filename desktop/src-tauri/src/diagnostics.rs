//! One process-wide, bounded log writer. Diagnostics WebViews only query this service.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{
        Arc, Condvar, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const SEGMENT_BYTES: u64 = 1024 * 1024;
static SERVICE: OnceLock<Service> = OnceLock::new();
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    id: u64,
    at: u64,
    run_id: String,
    source: String,
    level: String,
    channel: String,
    message: String,
    context: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    raw: Option<String>,
    #[serde(default)]
    has_raw: bool,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Input {
    pub level: String,
    pub channel: String,
    pub message: String,
    #[serde(default)]
    pub context: Value,
}
struct Store {
    root: PathBuf,
    run_id: String,
    last: u64,
    recent: VecDeque<Record>,
    segment: Option<PathBuf>,
    size: u64,
    day: u64,
}
struct Service {
    queue: Arc<(Mutex<WriterQueue>, Condvar)>,
    store: Arc<Mutex<Store>>,
    dropped: AtomicU64,
    raw_pending_bytes: AtomicU64,
    debug_logging: AtomicBool,
    error: Arc<Mutex<Option<String>>>,
    snapshot: Mutex<Value>,
    probes: Mutex<VecDeque<String>>,
    receipts: Mutex<DeliveryReceipts>,
}

enum LogWork {
    Tracked(Input, u64, DeliveryMonitor),
    Append(String, Vec<Input>),
}

struct RawWork {
    source: String,
    records: Vec<AcpRawInput>,
    bytes: u64,
}

enum WriterWork {
    Log(LogWork),
    Raw(RawWork),
    Flush(mpsc::Sender<()>),
}

struct WriterQueue {
    logs: VecDeque<LogWork>,
    raw: VecDeque<RawWork>,
    flushes: VecDeque<mpsc::Sender<()>>,
    log_capacity: usize,
    raw_capacity: usize,
}

impl WriterQueue {
    fn new(log_capacity: usize) -> Self {
        Self {
            logs: VecDeque::new(),
            raw: VecDeque::new(),
            flushes: VecDeque::new(),
            log_capacity,
            raw_capacity: log_capacity.max(256),
        }
    }
}

fn push_log_work(service: &Service, work: LogWork) -> Result<(), String> {
    let (lock, cv) = &*service.queue;
    let mut queue = lock.lock().map_err(|e| e.to_string())?;
    if queue.logs.len() >= queue.log_capacity {
        service.dropped.fetch_add(1, Ordering::Relaxed);
        return Err("日志写入队列已满".into());
    }
    queue.logs.push_back(work);
    cv.notify_one();
    Ok(())
}

fn push_raw_work(service: &Service, work: RawWork) -> Result<(), String> {
    let (lock, cv) = &*service.queue;
    let mut queue = lock.lock().map_err(|e| e.to_string())?;
    if queue.raw.len() >= queue.raw_capacity {
        service.dropped.fetch_add(1, Ordering::Relaxed);
        return Err("ACP 原文写入队列已满".into());
    }
    queue.raw.push_back(work);
    cv.notify_one();
    Ok(())
}

fn pop_writer_work(shared: &(Mutex<WriterQueue>, Condvar)) -> WriterWork {
    let (lock, cv) = shared;
    let mut queue = lock.lock().unwrap();
    loop {
        if let Some(work) = queue.logs.pop_front() {
            return WriterWork::Log(work);
        }
        if let Some(work) = queue.raw.pop_front() {
            return WriterWork::Raw(work);
        }
        if let Some(done) = queue.flushes.pop_front() {
            return WriterWork::Flush(done);
        }
        queue = cv.wait(queue).unwrap();
    }
}

#[derive(Deserialize)]
pub struct DeliveryId {
    epoch: String,
    sequence: u64,
}

#[derive(Default)]
struct DeliveryReceipts {
    logs: VecDeque<(uuid::Uuid, u64)>,
    raw: VecDeque<(uuid::Uuid, u64)>,
}

impl DeliveryReceipts {
    fn submit(
        &mut self,
        is_raw: bool,
        delivery: DeliveryId,
        enqueue: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let epoch = uuid::Uuid::parse_str(&delivery.epoch).map_err(|_| "无效的采集批次标识")?;
        if delivery.sequence == 0 {
            return Err("无效的采集批次序号".into());
        }
        let receipts = if is_raw {
            &mut self.raw
        } else {
            &mut self.logs
        };
        let previous = receipts.iter().position(|(id, _)| *id == epoch);
        // 每条发送队列按序处理。忽略已接收批次与迟到的旧批次。
        if previous.is_some_and(|index| receipts[index].1 >= delivery.sequence) {
            return Ok(());
        }
        enqueue()?;
        if let Some(index) = previous {
            receipts.remove(index);
        }
        if receipts.len() >= 32 {
            receipts.pop_front();
        }
        receipts.push_back((epoch, delivery.sequence));
        Ok(())
    }
}

fn submit_delivery(
    service: &Service,
    is_raw: bool,
    delivery: Option<DeliveryId>,
    enqueue: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if let Some(delivery) = delivery {
        service
            .receipts
            .lock()
            .map_err(|e| e.to_string())?
            .submit(is_raw, delivery, enqueue)
    } else {
        enqueue()
    }
}
/// 按调用方隔离日志缺口。写盘线程只在更新计数时持锁。
#[derive(Default, Clone)]
pub(crate) struct DeliveryMonitor(Arc<Mutex<DeliveryGap>>);
#[derive(Default, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryGap {
    count: u64,
    first_sequence: u64,
    last_sequence: u64,
    queue_full: u64,
    unavailable: u64,
    write_failed: u64,
}
impl DeliveryMonitor {
    pub(crate) fn snapshot(&self) -> Value {
        self.0.lock().map(|gap| json!(*gap)).unwrap_or_default()
    }
    fn lost(&self, sequence: u64, reason: &str) {
        if let Ok(mut gap) = self.0.lock() {
            if gap.count == 0 {
                gap.first_sequence = sequence;
            }
            gap.count += 1;
            gap.first_sequence = gap.first_sequence.min(sequence);
            gap.last_sequence = gap.last_sequence.max(sequence);
            match reason {
                "queue" => gap.queue_full += 1,
                "writer" => gap.write_failed += 1,
                _ => gap.unavailable += 1,
            }
        }
    }
    pub(crate) fn append(
        &self,
        sequence: u64,
        level: &str,
        channel: &str,
        message: &str,
        context: Value,
    ) {
        let Ok(service) = service() else {
            self.lost(sequence, "unavailable");
            return;
        };
        let entry = Input {
            level: level.into(),
            channel: channel.into(),
            message: message.into(),
            context,
        };
        if push_log_work(
            service,
            LogWork::Tracked(entry, sequence, self.clone()),
        )
        .is_err()
        {
            self.lost(sequence, "queue");
        }
    }
}

fn clean_text(value: &str) -> String {
    static SECRET: OnceLock<regex::Regex> = OnceLock::new();
    static URL: OnceLock<regex::Regex> = OnceLock::new();
    let value: String = value.chars().take(4096).collect();
    let value = SECRET.get_or_init(|| regex::Regex::new(r#"(?i)(bearer\s+|(?:password|token|secret|authorization|api[_-]?key)[\"']?\s*[=:]\s*[\"']?(?:bearer\s+)?)[^\s\"',;}]+"#).unwrap())
        .replace_all(&value, "${1}[REDACTED]");
    URL.get_or_init(|| regex::Regex::new(r"https?://[^\s]+").unwrap())
        .replace_all(&value, |caps: &regex::Captures| {
            let url = &caps[0];
            let without_query = url.split(['?', '#']).next().unwrap_or(url);
            if without_query.contains('@') {
                "[REDACTED URL]".to_string()
            } else {
                without_query.to_string()
            }
        })
        .into_owned()
}
fn sanitize(value: &Value, depth: usize) -> Value {
    sanitize_with_limit(value, depth, 5)
}
fn sanitize_with_limit(value: &Value, depth: usize, max_depth: usize) -> Value {
    if depth > max_depth {
        return json!("[truncated]");
    }
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .take(40)
                .map(|(key, value)| {
                    let lower = key.to_lowercase();
                    let private = [
                        "password",
                        "token",
                        "secret",
                        "authorization",
                        "cookie",
                        "apikey",
                        "api_key",
                        "privatekey",
                        "private_key",
                        "prompt",
                        "content",
                        "payload",
                        "stdin",
                        "stdout",
                        "stderr",
                        "args",
                    ]
                    .iter()
                    .any(|part| lower.contains(part));
                    (
                        key.chars().take(128).collect(),
                        if private {
                            json!("[REDACTED]")
                        } else {
                            sanitize_with_limit(value, depth + 1, max_depth)
                        },
                    )
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .take(600)
                .map(|v| sanitize_with_limit(v, depth + 1, max_depth))
                .collect(),
        ),
        Value::String(s) => json!(clean_text(s)),
        other => other.clone(),
    }
}
impl Store {
    fn new(root: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(&root)?;
        let mut store = Self {
            root,
            run_id: format!("{}-{}", now(), std::process::id()),
            last: now() * 1000,
            recent: VecDeque::new(),
            segment: None,
            size: 0,
            day: now() / 86_400_000,
        };
        if let Some(last) = read_records(store.files()?, &Query::default(), 1)
            .map_err(std::io::Error::other)?
            .last()
        {
            store.last = store.last.max(last.id);
        }
        Ok(store)
    }
    fn files(&self) -> std::io::Result<Vec<PathBuf>> {
        let mut files = fs::read_dir(&self.root)?
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.extension().is_some_and(|s| s == "jsonl")
                    && p.file_stem()
                        .and_then(|s| s.to_str())
                        .is_some_and(|s| s.starts_with("log-"))
            })
            .collect::<Vec<_>>();
        files.sort();
        Ok(files)
    }
    fn append(&mut self, source: &str, inputs: Vec<Input>) -> std::io::Result<()> {
        self.append_entries(source, inputs.into_iter().map(|item| (item, None)).collect())
    }
    fn append_impl(
        &mut self,
        source: &str,
        inputs: Vec<Input>,
        raw: Option<String>,
    ) -> std::io::Result<()> {
        let items = inputs
            .into_iter()
            .map(|item| (item, raw.clone()))
            .collect();
        self.append_entries(source, items)
    }
    fn append_entries(
        &mut self,
        source: &str,
        inputs: Vec<(Input, Option<String>)>,
    ) -> std::io::Result<()> {
        let mut bytes = Vec::new();
        let mut records = Vec::new();
        for (input, raw) in inputs {
            self.last = (self.last + 1).max(now() * 1000);
            let mut record = Record {
                id: self.last,
                at: now(),
                run_id: self.run_id.clone(),
                source: clean_text(source),
                level: if ["debug", "info", "warn", "error"].contains(&input.level.as_str()) {
                    input.level
                } else {
                    "info".into()
                },
                channel: input.channel.chars().take(80).collect(),
                message: clean_text(&input.message),
                context: sanitize(&input.context, 0),
                raw: None,
                has_raw: raw.is_some(),
            };
            let mut line = serde_json::to_vec(&record)?;
            if line.len() > 32 * 1024 {
                record.context =
                    json!({"operationId": record.context.get("operationId"), "truncated": true});
                line = serde_json::to_vec(&record)?;
            }
            if let Some(original) = raw {
                record.raw = Some(original);
                line = serde_json::to_vec(&record)?;
            }
            line.push(b'\n');
            bytes.extend(line);
            record.raw = None; // List/cache responses contain only metadata.
            records.push(record);
        }
        if bytes.is_empty() {
            return Ok(());
        }
        let batch_size = bytes.len() as u64;
        let day = now() / 86_400_000;
        if self.segment.is_none() || self.size + batch_size > SEGMENT_BYTES || self.day != day {
            self.day = day;
            self.segment = Some(self.root.join(format!("log-{:020}.jsonl", self.last)));
            self.size = 0;
        }
        let result = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.segment.as_ref().unwrap())
            .and_then(|mut file| {
                file.write_all(&bytes)?;
                file.flush()
            });
        if let Err(error) = result {
            // A partial write makes the current segment size uncertain.
            self.segment = None;
            return Err(error);
        }
        self.size += batch_size;
        self.recent.extend(records);
        while self.recent.len() > 2000 {
            self.recent.pop_front();
        }
        Ok(())
    }
}
#[derive(Default)]
struct SessionRequests {
    // The peer can use the same JSON-RPC id concurrently in the opposite direction.
    pending: std::collections::HashMap<(String, bool, Value), String>,
}

impl SessionRequests {
    fn resolve(&mut self, connection: &str, direction: &str, packet: &Value) -> Option<String> {
        let direct = packet
            .pointer("/params/sessionId")
            .or_else(|| packet.pointer("/result/sessionId"))
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
        let Some(id) = packet.get("id").filter(|v| v.is_number() || v.is_string()) else {
            return direct;
        };
        let request = packet.get("method").is_some();
        let key = (
            connection.to_owned(),
            (direction == "out") == request,
            id.clone(),
        );
        let previous = self.pending.remove(&key);
        if !request {
            return direct.or(previous);
        }
        if let Some(session) = &direct {
            if self.pending.len() >= 4096 {
                self.pending.clear();
            }
            self.pending.insert(key, session.clone());
        }
        direct
    }
}

pub fn start(app: &tauri::AppHandle) -> Result<(), String> {
    let root = crate::storage_location::logs_dir(app)?;
    start_writer(root, 128)
}

fn build_raw_entry(requests: &mut SessionRequests, record: AcpRawInput) -> (Input, Option<String>) {
    let metadata = serde_json::from_str::<Value>(&record.line).unwrap_or(Value::Null);
    let kind = if metadata.get("method").is_some() {
        if metadata.get("id").is_some() {
            "request"
        } else {
            "notification"
        }
    } else if metadata.get("id").is_some() {
        "response"
    } else {
        "invalid"
    };
    let mut context = json!({
        "connectionId": record.connection_id,
        "direction": record.direction,
        "capturedAt": record.at,
        "kind": kind,
        "operationId": metadata.get("id").map(|id| format!("acp-{}-{}", record.connection_id, id.as_str().map(str::to_owned).unwrap_or_else(|| id.to_string()))),
        "requestId": metadata.get("id"),
        "method": metadata.get("method"),
        "sessionId": requests.resolve(&record.connection_id, &record.direction, &metadata),
        "bytes": record.line.len()
    });
    if let Some(count) = metadata
        .pointer("/params/_coalesced/count")
        .and_then(Value::as_u64)
        && let Some(obj) = context.as_object_mut()
    {
        obj.insert("chunkCount".into(), json!(count));
    }
    (
        Input {
            level: "debug".into(),
            channel: "acp-raw".into(),
            message: "ACP 原始报文".into(),
            context,
        },
        Some(record.line),
    )
}

pub(crate) fn start_writer(root: PathBuf, capacity: usize) -> Result<(), String> {
    let store = Arc::new(Mutex::new(Store::new(root).map_err(|e| e.to_string())?));
    let error = Arc::new(Mutex::new(None));
    let queue = Arc::new((Mutex::new(WriterQueue::new(capacity)), Condvar::new()));
    let worker_queue = queue.clone();
    let writer = store.clone();
    let writer_error = error.clone();
    SERVICE
        .set(Service {
            queue,
            store,
            dropped: AtomicU64::new(0),
            raw_pending_bytes: AtomicU64::new(0),
            debug_logging: AtomicBool::new(false),
            error,
            snapshot: Mutex::new(Value::Null),
            probes: Mutex::new(VecDeque::new()),
            receipts: Mutex::new(DeliveryReceipts::default()),
        })
        .map_err(|_| "logger already started")?;
    std::thread::spawn(move || {
        let mut requests = SessionRequests::default();
        loop {
            let result = match pop_writer_work(&worker_queue) {
                WriterWork::Log(LogWork::Tracked(entry, sequence, monitor)) => {
                    let gap = monitor
                        .0
                        .lock()
                        .ok()
                        .map(|mut g| std::mem::take(&mut *g))
                        .unwrap_or_default();
                    let mut batch = Vec::with_capacity(2);
                    if gap.count > 0 {
                        batch.push(Input{level:"warn".into(),channel:entry.channel.clone(),message:"diagnostics.loss".into(),
                            context:json!({"event":"diagnostics.loss","sessionAlias":entry.context["sessionAlias"],"loss":gap,"recoveredAt":sequence})});
                    }
                    batch.push(entry);
                    let result = writer.lock().unwrap().append("native", batch);
                    if result.is_err() {
                        monitor.lost(sequence, "writer");
                        if gap.count > 0
                            && let Ok(mut g) = monitor.0.lock()
                        {
                            g.first_sequence = g.first_sequence.min(gap.first_sequence);
                            g.last_sequence = g.last_sequence.max(gap.last_sequence);
                            g.count += gap.count;
                            g.unavailable += gap.unavailable;
                            g.queue_full += gap.queue_full;
                            g.write_failed += gap.write_failed;
                        }
                    }
                    result
                }
                WriterWork::Log(LogWork::Append(source, batch)) => {
                    writer.lock().unwrap().append(&source, batch)
                }
                WriterWork::Raw(work) => {
                    let entries = work
                        .records
                        .into_iter()
                        .map(|record| build_raw_entry(&mut requests, record))
                        .collect();
                    let result = writer.lock().unwrap().append_entries(&work.source, entries);
                    if let Some(svc) = SERVICE.get() {
                        svc.raw_pending_bytes
                            .fetch_sub(work.bytes, Ordering::Relaxed);
                    }
                    result
                }
                WriterWork::Flush(done) => {
                    let _ = done.send(());
                    continue;
                }
            };
            *writer_error.lock().unwrap() = result.err().map(|e| e.to_string());
        }
    });
    log(
        "info",
        "app",
        "原生日志服务已启动",
        json!({"version": crate::desktop_version()}),
    );
    let previous_panic_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Release builds abort on panic: persist synchronously if the writer isn't holding the lock.
        if let Some(service) = SERVICE.get() {
            if let Ok(mut store) = service.store.try_lock() {
                let _ = store.append(
                    "native",
                    vec![Input {
                        level: "error".into(),
                        channel: "crash".into(),
                        message: "原生进程 panic".into(),
                        context: json!({"error": info.to_string()}),
                    }],
                );
            }
        }
        previous_panic_hook(info);
    }));
    Ok(())
}
fn service() -> Result<&'static Service, String> {
    SERVICE.get().ok_or("日志服务不可用".into())
}
fn enqueue(source: String, entries: Vec<Input>) -> Result<(), String> {
    let service = service()?;
    if entries.is_empty() {
        return Ok(());
    }
    push_log_work(service, LogWork::Append(source, entries))
}
fn flush_service(service: &Service, timeout: Duration) -> Result<(), String> {
    let (sender, receiver) = mpsc::channel();
    {
        let (lock, cv) = &*service.queue;
        let mut queue = lock.lock().map_err(|e| e.to_string())?;
        queue.flushes.push_back(sender);
        cv.notify_one();
    }
    receiver.recv_timeout(timeout).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn diagnostics_flush() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| flush_service(service()?, Duration::from_secs(2)))
        .await
        .map_err(|e| e.to_string())?
}
pub fn log(level: &str, channel: &str, message: &str, context: Value) {
    if level == "debug"
        && service().is_ok_and(|svc| !svc.debug_logging.load(Ordering::Relaxed))
    {
        return;
    }
    let _ = enqueue(
        "native".into(),
        vec![Input {
            level: level.into(),
            channel: channel.into(),
            message: message.into(),
            context,
        }],
    );
}
pub(crate) fn is_diagnostics_view(label: &str) -> bool {
    matches!(label, "main" | "diagnostics")
}

fn require_main_view(label: &str, error: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err(error.into())
    }
}

// 主窗口可以挂载浏览器子视图。权限校验应识别实际发起 IPC 的视图。
#[tauri::command]
pub fn diagnostics_append(
    webview: tauri::Webview,
    entries: Vec<Input>,
    delivery: Option<DeliveryId>,
) -> Result<(), String> {
    if !is_diagnostics_view(webview.label()) {
        return Err("无权写入诊断日志".into());
    }
    if entries.len() > 100
        || serde_json::to_vec(&entries)
            .map_err(|e| e.to_string())?
            .len()
            > 512 * 1024
    {
        return Err("日志批次过大".into());
    }
    submit_delivery(service()?, false, delivery, || {
        enqueue(webview.label().into(), entries)
    })
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpRawInput {
    line: String,
    connection_id: String,
    direction: String,
    at: u64,
}
#[tauri::command]
pub fn diagnostics_acp_append(
    webview: tauri::Webview,
    record: AcpRawInput,
    delivery: Option<DeliveryId>,
) -> Result<(), String> {
    require_main_view(webview.label(), "只有主窗口可以记录 ACP 原文")?;
    validate_raw_record(&record)?;
    let service = service()?;
    submit_delivery(service, true, delivery, || {
        enqueue_raw_batch(service, webview.label(), vec![record])
    })
}

#[tauri::command]
pub fn diagnostics_acp_append_batch(
    webview: tauri::Webview,
    records: Vec<AcpRawInput>,
    delivery: Option<DeliveryId>,
) -> Result<(), String> {
    require_main_view(webview.label(), "只有主窗口可以记录 ACP 原文")?;
    if records.is_empty() {
        return Ok(());
    }
    if records.len() > 100 {
        return Err("ACP 原文批次过大".into());
    }
    let mut total_bytes: u64 = 0;
    for record in &records {
        validate_raw_record(record)?;
        total_bytes = total_bytes
            .checked_add(record.line.len() as u64)
            .filter(|total| *total <= 32 * 1024 * 1024)
            .ok_or("ACP 原文批次过大")?;
    }
    let service = service()?;
    submit_delivery(service, true, delivery, || {
        enqueue_raw_batch(service, webview.label(), records)
    })
}

fn validate_raw_record(record: &AcpRawInput) -> Result<(), String> {
    if record.line.len() > 32 * 1024 * 1024 || !["in", "out"].contains(&record.direction.as_str()) {
        return Err("ACP 原文过大或方向无效".into());
    }
    Ok(())
}

fn enqueue_raw_batch(
    service: &Service,
    label: &str,
    records: Vec<AcpRawInput>,
) -> Result<(), String> {
    let bytes: u64 = records.iter().map(|r| r.line.len() as u64).sum();
    service
        .raw_pending_bytes
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |pending| {
            pending
                .checked_add(bytes)
                .filter(|total| *total <= 64 * 1024 * 1024)
        })
        .map_err(|_| "ACP 原文待写数据超过 64MB".to_string())?;
    push_raw_work(
        service,
        RawWork {
            source: label.into(),
            records,
            bytes,
        },
    )
    .inspect_err(|_| {
        service
            .raw_pending_bytes
            .fetch_sub(bytes, Ordering::Relaxed);
    })
}
#[tauri::command]
pub async fn diagnostics_raw(id: u64) -> Result<String, String> {
    let files = service()?
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .files()
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        read_records(
            files,
            &Query {
                after: Some(id.saturating_sub(1)),
                before: Some(id.saturating_add(1)),
                ..Default::default()
            },
            1,
        )?
        .pop()
        .and_then(|r| r.raw)
        .ok_or("原文不存在或已超过保留期限".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    after: Option<u64>,
    before: Option<u64>,
    level: Option<String>,
    channel: Option<String>,
    #[serde(default)]
    exclude_channels: Vec<String>,
    text: Option<String>,
    operation: Option<String>,
    session_id: Option<String>,
    #[serde(default)]
    connection_ids: Vec<String>,
    #[serde(default)]
    public_only: bool,
    since: Option<u64>,
}
fn matches(record: &Record, query: &Query) -> bool {
    let session = record
        .context
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let shared =
        session.is_none() && record.context.get("kind").and_then(Value::as_str) != Some("response");
    if query.public_only && !shared {
        return false;
    }
    if let Some(wanted) = query.session_id.as_deref() {
        let related = shared
            && record
                .context
                .get("connectionId")
                .and_then(Value::as_str)
                .is_some_and(|id| query.connection_ids.iter().any(|known| known == id));
        if session != Some(wanted) && !related {
            return false;
        }
    }
    query.after.is_none_or(|v| record.id > v)
        && query.before.is_none_or(|v| record.id < v)
        && query.since.is_none_or(|v| record.at >= v)
        && query
            .level
            .as_ref()
            .is_none_or(|v| v.is_empty() || &record.level == v)
        && query
            .channel
            .as_ref()
            .is_none_or(|v| v.is_empty() || record.channel.contains(v))
        && !query
            .exclude_channels
            .iter()
            .any(|excluded| excluded == &record.channel)
        && query.operation.as_ref().is_none_or(|v| {
            v.is_empty()
                || record.context.get("operationId").and_then(Value::as_str) == Some(v.as_str())
        })
        && query.text.as_ref().is_none_or(|v| {
            v.is_empty()
                || serde_json::to_string(record)
                    .unwrap_or_default()
                    .to_lowercase()
                    .contains(&v.to_lowercase())
        })
}
fn read_records(files: Vec<PathBuf>, query: &Query, limit: usize) -> Result<Vec<Record>, String> {
    let mut result = Vec::new();
    for path in files.into_iter().rev() {
        let text = match fs::read_to_string(path) {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        for line in text.lines().rev() {
            if let Ok(record) = serde_json::from_str::<Record>(line) {
                if matches(&record, query) {
                    result.push(record);
                    if result.len() >= limit {
                        result.reverse();
                        return Ok(result);
                    }
                }
            }
        }
    }
    result.reverse();
    Ok(result)
}
#[tauri::command]
pub async fn diagnostics_query(query: Query) -> Result<Vec<Record>, String> {
    let service = service()?;
    if let Some(after) = query.after {
        let store = service.store.lock().map_err(|e| e.to_string())?;
        if after >= store.last {
            return Ok(Vec::new());
        }
        if store.recent.front().is_some_and(|v| after >= v.id) {
            return Ok(store
                .recent
                .iter()
                .filter(|r| matches(r, &query))
                .cloned()
                .collect());
        }
    }
    let files = service
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .files()
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut records = read_records(files, &query, 500)?;
        for record in &mut records {
            record.raw = None;
        }
        Ok(records)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn storage_log_name(name: &str) -> bool {
    name.strip_prefix("log-")
        .and_then(|name| name.strip_suffix(".jsonl"))
        .is_some_and(|id| id.len() == 20 && id.bytes().all(|byte| byte.is_ascii_digit()))
}

#[tauri::command]
pub fn diagnostics_storage_list(webview: tauri::Webview) -> Result<Value, String> {
    require_main_view(webview.label(), "只有主窗口可以管理日志存储")?;
    let service = service()?;
    let store = service.store.lock().map_err(|e| e.to_string())?;
    let mut rows = Vec::new();
    for path in store.files().map_err(|e| e.to_string())? {
        let Some(key) = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| storage_log_name(name))
        else {
            continue;
        };
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !meta.is_file() {
            continue;
        }
        rows.push(json!({
            "key": key,
            "bytes": meta.len(),
            "revision": log_revision(&meta)?,
        }));
    }
    Ok(json!(rows))
}

fn log_revision(meta: &fs::Metadata) -> Result<String, String> {
    let modified = meta
        .modified()
        .map_err(|e| e.to_string())?
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    Ok(format!("{}:{}", meta.len(), modified))
}

#[tauri::command]
pub fn diagnostics_storage_remove(
    webview: tauri::Webview,
    key: String,
    revision: String,
) -> Result<bool, String> {
    require_main_view(webview.label(), "只有主窗口可以管理日志存储")?;
    if !storage_log_name(&key) {
        return Err("无效的日志文件名".into());
    }
    let service = service()?;
    let mut store = service.store.lock().map_err(|e| e.to_string())?;
    let Some(path) = store
        .files()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|path| path.file_name().and_then(|name| name.to_str()) == Some(key.as_str()))
    else {
        return Ok(false);
    };
    let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || log_revision(&meta)? != revision {
        return Ok(false);
    }
    fs::remove_file(&path).map_err(|e| e.to_string())?;
    if store.segment.as_ref() == Some(&path) {
        store.segment = None;
        store.size = 0;
    }
    // Recent entries carry no segment identity. Queries can rebuild from remaining files.
    store.recent.clear();
    Ok(true)
}

#[tauri::command]
pub fn diagnostics_status(app: tauri::AppHandle) -> Result<Value, String> {
    let service = service()?;
    let observing = app.get_webview_window("diagnostics").is_some();
    let debug_logging = service.debug_logging.load(Ordering::Relaxed);
    Ok(json!({"now": now(),
        "droppedBatches": service.dropped.load(Ordering::Relaxed), "error": *service.error.lock().unwrap(),
        "observing": observing, "debugLogging": debug_logging, "latestId": service.store.lock().unwrap().last}))
}

#[tauri::command]
pub fn diagnostics_set_debug(webview: tauri::Webview, enabled: bool) -> Result<bool, String> {
    if !is_diagnostics_view(webview.label()) {
        return Err("无权修改 Debug 日志开关".into());
    }
    let service = service()?;
    let previous = service.debug_logging.swap(enabled, Ordering::Relaxed);
    if previous != enabled {
        log(
            "info",
            "diagnostics",
            if enabled {
                "已开启 Debug 日志采集"
            } else {
                "已关闭 Debug 日志采集"
            },
            json!({ "debugLogging": enabled }),
        );
    }
    Ok(enabled)
}
#[tauri::command]
pub fn diagnostics_snapshot(
    webview: tauri::Webview,
    snapshot: Option<Value>,
) -> Result<Value, String> {
    if !is_diagnostics_view(webview.label()) {
        return Err("无权读取运行状态".into());
    }
    if snapshot.is_some() {
        require_main_view(webview.label(), "只有主窗口可以发布运行状态")?;
    }
    let service = service()?;
    if let Some(value) = snapshot {
        if serde_json::to_vec(&value).map_err(|e| e.to_string())?.len() > 512 * 1024 {
            return Err("状态快照过大".into());
        }
        *service.snapshot.lock().unwrap() =
            json!({"at": now(), "data": sanitize_with_limit(&value, 0, 8)});
    }
    Ok(service.snapshot.lock().unwrap().clone())
}

/// Diagnostics can request a bounded, deduplicated probe; only the main
/// window may consume it and execute against its own connection service.
#[tauri::command]
pub fn diagnostics_probe_request(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    if window.label() != "diagnostics" {
        return Err("只有诊断窗口可以请求连接测试".into());
    }
    let service = service()?;
    let mut queue = service.probes.lock().map_err(|e| e.to_string())?;
    enqueue_probe(&mut queue, id)
}
fn enqueue_probe(queue: &mut VecDeque<String>, id: String) -> Result<(), String> {
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("连接标识不合法".into());
    }
    if !queue.contains(&id) {
        if queue.len() >= 128 {
            return Err("连接测试请求过多".into());
        }
        queue.push_back(id);
    }
    Ok(())
}

#[tauri::command]
pub fn diagnostics_probe_take(webview: tauri::Webview) -> Result<Vec<String>, String> {
    require_main_view(webview.label(), "只有主窗口可以执行连接测试")?;
    let service = service()?;
    let mut queue = service.probes.lock().map_err(|e| e.to_string())?;
    Ok(queue.drain(..).collect())
}
#[tauri::command]
pub async fn diagnostics_export(path: String, query: Query) -> Result<usize, String> {
    let root = service()?.store.lock().unwrap().root.clone();
    let destination = PathBuf::from(path);
    if destination.extension().is_none_or(|v| v != "jsonl") {
        return Err("请选择 .jsonl 文件".into());
    }
    if destination.starts_with(&root) {
        return Err("不能覆盖正在记录的日志".into());
    }
    let files = service()?
        .store
        .lock()
        .unwrap()
        .files()
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        // Stream bounded segments; export does not allocate the entire history in memory.
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&destination)
            .map_err(|e| e.to_string())?;
        let mut count = 0;
        for path in files {
            let records = read_records(vec![path], &query, usize::MAX)?;
            for record in records {
                serde_json::to_writer(&mut file, &record).map_err(|e| e.to_string())?;
                file.write_all(b"\n").map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn diagnostics_open(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("diagnostics") {
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    tauri::WebviewWindowBuilder::new(
        &app,
        "diagnostics",
        tauri::WebviewUrl::App("index.html?diagnostics=1".into()),
    )
    .title("AAW Desktop · 诊断")
    .inner_size(1100.0, 760.0)
    .min_inner_size(800.0, 500.0)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popup_delivery_reports_writer_failure_queue_pressure_and_recovery() {
        // 日志服务是进程单例，隔离启动且只向本用例的临时目录写入。
        if std::env::var_os("AAW_TEST_POPUP_LOG").is_none() {
            let result=std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact","diagnostics::tests::popup_delivery_reports_writer_failure_queue_pressure_and_recovery"])
                .env("AAW_TEST_POPUP_LOG","1").status().unwrap();
            assert!(result.success());
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("logs");
        start_writer(root.clone(), 1).unwrap();
        let flush = || {
            flush_service(service().unwrap(), Duration::from_secs(5)).unwrap();
        };
        flush();
        let monitor = DeliveryMonitor::default();
        let append = |seq| {
            monitor.append(
                seq,
                "info",
                "browser-popup",
                "popup.received",
                json!({"sequence":seq,"sessionAlias":"fixture"}),
            )
        };
        let moved = tmp.path().join("unavailable");
        fs::rename(&root, &moved).unwrap();
        append(1);
        flush();
        assert_eq!(monitor.snapshot()["writeFailed"], 1);
        fs::rename(&moved, &root).unwrap();
        append(2);
        flush();
        assert_eq!(monitor.snapshot()["count"], 0);
        for sequence in 3..1027 {
            append(sequence)
        }
        flush();
        append(1027);
        flush();
        let log = fs::read_dir(&root)
            .unwrap()
            .map(|file| fs::read_to_string(file.unwrap().path()).unwrap())
            .collect::<String>();
        let rows = log
            .lines()
            .map(|s| serde_json::from_str::<Value>(s).unwrap())
            .collect::<Vec<_>>();
        let losses = rows
            .iter()
            .filter(|r| r["message"] == "diagnostics.loss")
            .collect::<Vec<_>>();
        assert!(
            losses
                .iter()
                .any(|r| r["context"]["loss"]["writeFailed"] == 1)
        );
        assert!(
            losses
                .iter()
                .any(|r| r["context"]["loss"]["queueFull"].as_u64().unwrap_or(0) > 0)
        );
        let lost: u64 = losses
            .iter()
            .map(|r| r["context"]["loss"]["count"].as_u64().unwrap())
            .sum();
        assert_eq!(
            lost + rows
                .iter()
                .filter(|r| r["message"] == "popup.received")
                .count() as u64,
            1027
        );
    }

    #[test]
    fn concurrent_session_response_identity() {
        let mut requests = SessionRequests::default();
        for (conn, dir, session) in [
            ("a", "out", "one"),
            ("a", "in", "two"),
            ("b", "out", "three"),
        ] {
            requests.resolve(
                conn,
                dir,
                &json!({"id":1,"method":"x","params":{"sessionId":session}}),
            );
        }
        for (conn, dir, session) in [
            ("a", "out", "two"),
            ("b", "in", "three"),
            ("a", "in", "one"),
        ] {
            assert_eq!(
                requests
                    .resolve(conn, dir, &json!({"id":1,"error":{}}))
                    .as_deref(),
                Some(session)
            );
        }
        assert_eq!(
            requests
                .resolve("a", "in", &json!({"id":2,"result":{"sessionId":"new"}}))
                .as_deref(),
            Some("new")
        );
    }

    #[test]
    fn retries_reuse_the_receipt_and_rejected_batches_can_try_again() {
        let epoch = uuid::Uuid::new_v4().to_string();
        let id = |sequence| DeliveryId {
            epoch: epoch.clone(),
            sequence,
        };
        let mut receipts = DeliveryReceipts::default();
        let mut accepted = 0;
        let mut accept = || {
            accepted += 1;
            Ok(())
        };

        assert!(
            receipts
                .submit(false, id(1), || Err("队列已满".into()))
                .is_err()
        );
        receipts.submit(false, id(1), &mut accept).unwrap();
        receipts.submit(false, id(1), &mut accept).unwrap();
        receipts.submit(false, id(2), &mut accept).unwrap();
        receipts.submit(false, id(1), &mut accept).unwrap();
        receipts.submit(true, id(1), &mut accept).unwrap();
        receipts.submit(true, id(1), &mut accept).unwrap();
        assert_eq!(accepted, 3);
    }

    #[test]
    fn diagnosis_permissions_use_only_the_calling_view_label() {
        assert!(is_diagnostics_view("main"));
        assert!(is_diagnostics_view("diagnostics"));
        assert!(require_main_view("main", "拒绝").is_ok());
        assert_eq!(require_main_view("diagnostics", "拒绝"), Err("拒绝".into()));

        for label in ["browser-test", "main-child", "diagnostics-child", ""] {
            assert!(!is_diagnostics_view(label));
            assert_eq!(require_main_view(label, "拒绝"), Err("拒绝".into()));
        }
    }

    #[test]
    fn probe_queue_is_bounded_and_deduplicated() {
        let mut queue = VecDeque::new();
        let id = "00000000-0000-0000-0000-000000000001".to_string();
        enqueue_probe(&mut queue, id.clone()).unwrap();
        enqueue_probe(&mut queue, id).unwrap();
        assert_eq!(queue.len(), 1);
        assert!(enqueue_probe(&mut queue, "not-an-id".to_owned()).is_err());
        for n in 2..=128 {
            enqueue_probe(&mut queue, format!("00000000-0000-0000-0000-{n:012x}")).unwrap();
        }
        assert!(
            enqueue_probe(
                &mut queue,
                "00000000-0000-0000-0000-000000000100".to_owned()
            )
            .is_err()
        );
        assert_eq!(queue.len(), 128);
    }
    #[test]
    fn snapshot_preserves_project_identity_and_redacts_secrets() {
        let input = json!({"connections":[{"sessions":[{"project":{"id":"c:/project","path":"C:/Project"}, "token":"private"}]}]});
        let output = sanitize_with_limit(&input, 0, 8);
        assert_eq!(
            output["connections"][0]["sessions"][0]["project"]["id"],
            "c:/project"
        );
        assert_eq!(
            output["connections"][0]["sessions"][0]["token"],
            "[REDACTED]"
        );
    }
    static ID: AtomicU64 = AtomicU64::new(0);
    fn root() -> PathBuf {
        std::env::temp_dir().join(format!(
            "aaw-diagnostics-test-{}-{}-{}",
            std::process::id(),
            now(),
            ID.fetch_add(1, Ordering::Relaxed)
        ))
    }
    #[test]
    fn raw_lines_survive_restart_and_export_serialization_without_redaction_or_truncation() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        let original = format!(
            " {{ \"id\" : 1, \"result\" : {{ \"content\" : \"{}\", \"token\" : \"literal-value\" }} }} ",
            "原文".repeat(20000)
        );
        store
            .append_impl("main", vec![input(1)], Some(original.clone()))
            .unwrap();
        assert!(store.recent.back().unwrap().has_raw);
        assert!(store.recent.back().unwrap().raw.is_none());
        drop(store);
        let store = Store::new(root.clone()).unwrap();
        let rows = read_records(store.files().unwrap(), &Query::default(), 500).unwrap();
        assert_eq!(rows[0].raw.as_deref(), Some(original.as_str()));
        let exported = serde_json::to_string(&rows[0]).unwrap();
        let restored: Record = serde_json::from_str(&exported).unwrap();
        assert_eq!(restored.raw, Some(original));
        assert_eq!(restored.context["password"], "[REDACTED]");
        assert!(exported.contains("hasRaw"));
        fs::remove_dir_all(root).unwrap();
    }

    fn input(n: usize) -> Input {
        Input {
            level: "info".into(),
            channel: "session".into(),
            message: format!("事件 {n}"),
            context: json!({"operationId": "op-1", "password": "never-store", "error": "Bearer private-value", "url": "https://example.com/a?token=hidden"}),
        }
    }
    #[test]
    fn session_query_excludes_other_sessions_and_unrelated_connections() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        let entries = [
            json!({"sessionId":"one","connectionId":"shared"}),
            json!({"sessionId":"two","connectionId":"shared"}),
            json!({"connectionId":"shared"}),
            json!({"connectionId":"other"}),
            json!({"connectionId":"shared","kind":"response"}),
            json!({"sessionId":"one"}),
        ]
        .into_iter()
        .enumerate()
        .map(|(n, context)| Input {
            context,
            ..input(n)
        })
        .collect();
        store.append("main", entries).unwrap();
        let query: Query =
            serde_json::from_value(json!({"sessionId":"one","connectionIds":["shared"]})).unwrap();
        let rows = read_records(store.files().unwrap(), &query, 500).unwrap();
        assert_eq!(
            rows.iter()
                .map(|row| row.message.as_str())
                .collect::<Vec<_>>(),
            ["事件 0", "事件 2", "事件 5"]
        );
        drop(store);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn persistence_restart_filter_pagination_and_redaction() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        store.append("main", (0..30).map(input).collect()).unwrap();
        let first = read_records(store.files().unwrap(), &Query::default(), 10).unwrap();
        assert_eq!(first.len(), 10);
        assert_eq!(first[0].message, "事件 20");
        let previous = read_records(
            store.files().unwrap(),
            &Query {
                before: Some(first[0].id),
                operation: Some("op-1".into()),
                ..Default::default()
            },
            10,
        )
        .unwrap();
        assert_eq!(previous[0].message, "事件 10");
        let mut restarted = Store::new(root.clone()).unwrap();
        restarted.append("native", vec![input(30)]).unwrap();
        let all = read_records(restarted.files().unwrap(), &Query::default(), 100).unwrap();
        assert_eq!(all.len(), 31);
        assert!(all.windows(2).all(|pair| pair[0].id < pair[1].id));
        let encoded = serde_json::to_string(&all).unwrap();
        for secret in ["never-store", "private-value", "token=hidden"] {
            assert!(!encoded.contains(secret));
        }
        assert_eq!(all[0].context["url"], "https://example.com/a");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn opening_the_store_preserves_old_segments() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        fs::write(root.join("keep.txt"), "not a log").unwrap();
        store.append("main", vec![input(1)]).unwrap();
        let segment = store.files().unwrap().pop().unwrap();
        fs::File::options()
            .write(true)
            .open(&segment)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(1))
            .unwrap();
        drop(store);
        let reopened = Store::new(root.clone()).unwrap();
        assert_eq!(reopened.files().unwrap(), vec![segment]);
        assert!(root.join("keep.txt").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn oversized_context_is_bounded_and_corrupt_tail_is_recoverable() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        let mut record = input(1);
        record.context = json!({"operationId":"large", "items": vec!["x".repeat(4096); 200]});
        store.append("main", vec![record]).unwrap();
        let file = store.files().unwrap().pop().unwrap();
        assert!(fs::metadata(&file).unwrap().len() < 32768);
        OpenOptions::new()
            .append(true)
            .open(file)
            .unwrap()
            .write_all(b"{broken")
            .unwrap();
        let records = read_records(store.files().unwrap(), &Query::default(), 500).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].context["operationId"], "large");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn segments_rotate_and_keep_old_records() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        for n in 0..8 {
            let entries = (0..100)
                .map(|_| Input {
                    level: "info".into(),
                    channel: "test".into(),
                    message: "x".repeat(4000),
                    context: json!({"batch":n}),
                })
                .collect();
            store.append("main", entries).unwrap();
        }
        assert!(store.files().unwrap().len() > 1);
        let files = store.files().unwrap();
        assert_eq!(
            read_records(files.clone(), &Query::default(), 800)
                .unwrap()
                .len(),
            800
        );
        assert_eq!(
            read_records(files, &Query::default(), 1).unwrap()[0].context["batch"],
            7
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn new_segment_preserves_existing_logs_over_the_reminder_threshold() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        let oldest = root.join("log-00000000000000000001.jsonl");
        fs::File::create(&oldest)
            .unwrap()
            .set_len(100 * SEGMENT_BYTES)
            .unwrap();

        store.append("main", vec![input(1)]).unwrap();
        assert!(oldest.exists());
        let segment = store.segment.clone();
        store.append("main", vec![input(2)]).unwrap();
        assert_eq!(store.segment, segment);
        let rows = read_records(vec![segment.unwrap()], &Query::default(), 10).unwrap();
        assert_eq!(rows.len(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn raw_batch_extracts_chunk_count_and_query_excludes_channels() {
        let root = root();
        let mut store = Store::new(root.clone()).unwrap();
        let mut requests = SessionRequests::default();
        let coalesced = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s-1",
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": "完整回复" }
                },
                "_coalesced": { "count": 12, "firstAt": 100, "lastAt": 500, "rawBytes": 2400 }
            }
        })
        .to_string();
        let entries = vec![
            build_raw_entry(
                &mut requests,
                AcpRawInput {
                    line: coalesced,
                    connection_id: "c-1".into(),
                    direction: "in".into(),
                    at: 500,
                },
            ),
            (input(1), None),
        ];
        store.append_entries("main", entries).unwrap();
        let all = read_records(store.files().unwrap(), &Query::default(), 50).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].channel, "acp-raw");
        assert_eq!(all[0].context["chunkCount"], 12);
        let filtered = read_records(
            store.files().unwrap(),
            &Query {
                exclude_channels: vec!["acp-raw".into()],
                ..Default::default()
            },
            50,
        )
        .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].channel, "session");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn raw_queue_isolation_preserves_structured_logs_and_gates_native_debug() {
        if std::env::var_os("AAW_TEST_RAW_ISOLATION").is_none() {
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "diagnostics::tests::raw_queue_isolation_preserves_structured_logs_and_gates_native_debug",
                ])
                .env("AAW_TEST_RAW_ISOLATION", "1")
                .status()
                .unwrap();
            assert!(result.success());
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("logs");
        start_writer(root.clone(), 4).unwrap();
        let svc = service().unwrap();

        // 默认关闭 Debug 日志开关时，原生 debug 日志静默跳过；显式开启后记录。
        log("debug", "browser", "skipped-when-closed", json!({}));
        svc.debug_logging.store(true, Ordering::Relaxed);
        log("debug", "browser", "kept-when-open", json!({}));
        flush_service(svc, Duration::from_secs(5)).unwrap();

        // 锁住 Store 模拟写盘拥塞，将 raw 队列打满，结构化日志队列仍必须可写入且优先落盘。
        let hold = svc.store.lock().unwrap();
        for n in 0..300 {
            let _ = enqueue_raw_batch(
                svc,
                "main",
                vec![AcpRawInput {
                    line: format!(r#"{{"method":"session/update","n":{n}}}"#),
                    connection_id: "c-1".into(),
                    direction: "in".into(),
                    at: n as u64,
                }],
            );
        }
        enqueue(
            "native".into(),
            vec![Input {
                level: "error".into(),
                channel: "app".into(),
                message: "must-not-be-dropped".into(),
                context: json!({}),
            }],
        )
        .expect("raw queue pressure must not reject structured error logs");
        drop(hold);
        flush_service(svc, Duration::from_secs(5)).unwrap();

        let files = svc.store.lock().unwrap().files().unwrap();
        let rows = read_records(files, &Query::default(), 500).unwrap();
        let messages: Vec<&str> = rows.iter().map(|r| r.message.as_str()).collect();
        assert!(!messages.contains(&"skipped-when-closed"));
        assert!(messages.contains(&"kept-when-open"));
        assert!(messages.contains(&"must-not-be-dropped"));
    }
}
