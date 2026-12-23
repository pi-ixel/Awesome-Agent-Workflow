mod terminology;
use regex::{Captures, Regex};
use serde_json::{Value, json};
use std::{
    ffi::{CStr, c_char, c_void},
    io::{self, BufRead},
    time::{Duration, Instant},
};
type P = *const c_void;
unsafe extern "C" {
    fn init() -> P;
    fn SherpaOnnxCreateOfflineStream(r: P) -> P;
    fn SherpaOnnxAcceptWaveformOffline(s: P, rate: i32, x: *const f32, n: i32);
    fn SherpaOnnxDecodeOfflineStream(r: P, s: P);
    fn SherpaOnnxGetOfflineStreamResult(s: P) -> *const *const c_char;
    fn SherpaOnnxDestroyOfflineRecognizerResult(v: *const *const c_char);
    fn SherpaOnnxDestroyOfflineStream(s: P);
    fn SherpaOnnxDestroyOfflineRecognizer(r: P);
}
struct Engine(P);
impl Drop for Engine {
    fn drop(&mut self) {
        unsafe { SherpaOnnxDestroyOfflineRecognizer(self.0) }
    }
}
impl Engine {
    fn decode(&self, x: &[f32]) -> String {
        unsafe {
            let s = SherpaOnnxCreateOfflineStream(self.0);
            assert!(!s.is_null());
            SherpaOnnxAcceptWaveformOffline(s, 16000, x.as_ptr(), x.len().try_into().unwrap());
            SherpaOnnxDecodeOfflineStream(self.0, s);
            let result = SherpaOnnxGetOfflineStreamResult(s);
            assert!(!result.is_null());
            let text = CStr::from_ptr(*result).to_string_lossy().into_owned();
            SherpaOnnxDestroyOfflineRecognizerResult(result);
            SherpaOnnxDestroyOfflineStream(s);
            text
        }
    }
}
fn clean(s: &str) -> String {
    s.to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || ('一'..='鿿').contains(c))
        .collect()
}
fn wav(path: &str) -> Vec<f32> {
    pcm(&std::fs::read(path).unwrap())
}
fn pcm(b: &[u8]) -> Vec<f32> {
    assert_eq!(&b[8..12], b"WAVE");
    let mut k = 12;
    loop {
        let n = u32::from_le_bytes(b[k + 4..k + 8].try_into().unwrap()) as usize;
        if &b[k..k + 4] == b"data" {
            return b[k + 8..k + 8 + n]
                .chunks_exact(2)
                .map(|p| i16::from_le_bytes([p[0], p[1]]) as f32 / 32768.)
                .collect();
        }
        k += 8 + n + (n % 2);
    }
}
fn rx(s: &str) -> Regex {
    Regex::new(s).unwrap()
}
struct Lex {
    official: Vec<Value>,
    terms: terminology::Terms,
    rules: Vec<(String, Regex, Regex, Regex)>,
    guard: Regex,
    lang: Regex,
    veto: Regex,
    tail: Regex,
    partial: Regex,
}
impl Lex {
    fn new() -> Self {
        let terms: Vec<[String; 4]> =
            serde_json::from_slice(&include_bytes!("../terms.json")[..]).unwrap();
        Self {
            official: std::env::var_os("AAW_DICTIONARY")
                .map(|file| serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap())
                .unwrap_or_default(),
            terms: terminology::Terms::new(),
            rules: terms
                .into_iter()
                .map(|[t, a, c, v]| (t, rx(&a), rx(&format!("(?i){c}")), rx(&format!("(?i){v}"))))
                .collect(),
            guard: rx(
                r"(?i)执行|运行|命令|终端|引用|字段|分支叫|标签名|目录|日志原文|敲入|键入|参数|路径|原样|字面|变量名|函数名|文件名|脚本|别名|快捷键|指令|[{}$<>;:=@#%&*/\\|_\x22\x27\x60\[\]~-]|[a-z0-9]\.[a-z0-9]|(?:^|[^a-z])(?:rg|sed|awk|gh|glab|ssh\s+[a-z0-9.]+|scp|sh|zsh|wsl|findstr|iex|codehub\s+cli\s+[a-z]+|(?:codehub|cli)\s+(?:mr|dts|list|login|help|version)|git|npm|pnpm|cargo|curl|pip|python|node|docker|bash|cmd|powershell|cd|grep|echo|ls|rm|cat|make|go|ssh-keygen)(?:$|[^a-z])",
            ),
            lang: rx(
                r"(?i)(使用|用|采用|基于|改用)\s*(rt|ret|rst|ruts|rust|rest)\s*(实现|重构|重写|开发|编写|修复|构建|语言|封装|写一个)",
            ),
            veto: rx(
                "(?i)接口|协议|API|(?-i:REST)|rest.{0,6}服务|架构|风格|格式|文档|请求|实时|变量|返回值|寄存器",
            ),
            tail: rx("[a-zA-Z0-9]+$"),
            partial: rx("(?i)(ACP|MCP|SSH)绘画.*$"),
        }
    }
    fn correct(&self, raw: &str) -> String {
        if self.guard.is_match(raw) {
            return raw.into();
        }
        let mut s = raw.to_owned();
        for (t, a, c, v) in &self.rules {
            s = a
                .replace_all(&s, |cap: &Captures| {
                    let m = cap.get(0).unwrap();
                    let l = &s[..m.start()];
                    let l = &l[l.char_indices().rev().nth(8).map_or(0, |x| x.0)..];
                    let r: String = s[m.end()..].chars().take(9).collect();
                    if !v.is_match(&format!("{l}{}{r}", m.as_str()))
                        && c.is_match(&format!("{l}{t}{r}"))
                    {
                        t.clone()
                    } else {
                        m.as_str().to_string()
                    }
                })
                .into_owned();
        }
        if self.veto.is_match(&s) {
            s
        } else {
            self.lang.replace_all(&s, "$1 Rust $3").into_owned()
        }
    }
}
fn corrected(lex: &Lex, raw: &str, opts: &Value) -> String {
    if opts["correct"] == false
        || lex.guard.is_match(raw)
        || raw.is_ascii()
        || lex.terms.protected(raw)
    {
        return raw.into();
    }
    let builtin = |text: &str| lex.terms.fix(&lex.correct(text));
    let rules = opts["rules"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(&lex.official);
    if rules.clone().next().is_none() {
        return builtin(raw);
    };
    // Reserve original spans in project/global priority order. Never rescan replacement text.
    let mut occupied = vec![false; raw.len()];
    let mut edits = Vec::new();
    for rule in rules {
        let (Some(from), Some(to)) = (rule["from"].as_str(), rule["to"].as_str()) else {
            continue;
        };
        if from.is_empty() || to.is_empty() {
            continue;
        }
        let context = rule["context"].as_str().unwrap_or("");
        let exclude = rule["exclude"].as_str().unwrap_or("");
        if !exclude.is_empty() && raw.contains(exclude) {
            continue;
        }
        for (start, _) in raw.match_indices(from) {
            let end = start + from.len();
            let left = &raw[..start];
            let right = &raw[end..];
            let word = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_';
            if occupied[start..end].contains(&true)
                || (from.as_bytes().first().is_some_and(word)
                    && left.as_bytes().last().is_some_and(word))
                || (from.as_bytes().last().is_some_and(word)
                    && right.as_bytes().first().is_some_and(word))
            {
                continue;
            }
            if !context.is_empty() {
                let boundary = ['。', '！', '？', '；', '!', '?', '\n'];
                let lo = start - left.rsplit(boundary).next().unwrap_or("").len();
                let hi = end + right.split(boundary).next().unwrap_or("").len();
                if !raw[lo..hi].contains(context) {
                    continue;
                }
            }
            occupied[start..end].fill(true);
            edits.push((start, end, to));
        }
    }
    if edits.is_empty() {
        return builtin(raw);
    }
    edits.sort_unstable_by_key(|e| e.0);
    let mut result = String::with_capacity(raw.len());
    let mut pos = 0;
    for (start, end, to) in edits {
        if start > pos {
            result.push_str(&builtin(&raw[pos..start]));
        }
        result.push_str(to);
        pos = end;
    }
    if pos < raw.len() {
        result.push_str(&builtin(&raw[pos..]));
    }
    result
}

#[derive(Default)]
struct Segment {
    audio: Vec<f32>,
    last: usize,
    next: usize,
    pending: Option<String>,
    prev: String,
    id: u64,
    rev: u64,
}
impl Segment {
    fn push(&mut self, frame: &[f32], engine: &Engine, lex: &Lex, opt: &Value) {
        let end = frame.is_empty();
        if frame.iter().any(|v| v.abs() > 0.009) {
            self.last = self.audio.len() + frame.len();
            self.pending = None;
            if self.next == 0 {
                // Wait for 680 ms of speech before the first preview.
                self.next = self.audio.len() + 10_880
            }
        }
        if self.next == 0 && self.audio.len() >= 3200 {
            self.audio.drain(..320);
        }
        self.audio.extend_from_slice(frame);
        if self.next == 0 {
            return;
        }
        let n = self.audio.len();
        let gap = n - self.last;
        let done = end || gap >= 6400 || n >= 128000;
        if self.pending.is_none() && (gap >= 2240 || done) {
            let mut y = self.audio.clone();
            if !done {
                y.resize(self.last + 6400, 0.)
            }
            self.pending = Some(engine.decode(&y));
        }
        let raw = if done {
            self.pending.take().unwrap()
        } else if gap < 960 && n >= self.next {
            // Pad only the preview by 150 ms. Keep the original PCM intact for finalization.
            let started = Instant::now();
            self.audio.resize(n + 2400, 0.0);
            let preview = engine.decode(&self.audio);
            self.audio.truncate(n);
            // Retry an empty first preview sooner. Budget at most one third for decoding.
            let step = if self.prev.is_empty() && n < 18_000 {
                9600
            } else {
                25_600
            };
            self.next = n + step.max((started.elapsed().as_secs_f64() * 48_000.) as usize);
            preview
        } else {
            return;
        };
        let mut text = corrected(lex, &raw, opt);
        if !done {
            text = lex
                .tail
                .replace(
                    text.trim_end_matches(['。', '，', '、', '！', '？', '.', ' ']),
                    "",
                )
                .into_owned();
            text = lex.partial.replace(text.trim(), "$1").into_owned();
            if !clean(&text).starts_with(&clean(&self.prev)) || text == self.prev {
                return;
            }
            self.prev = text.clone()
        }
        self.rev += 1;
        println!(
            "{}",
            json!({"kind":if done{"final"}else{"preview"},"text":text,"segment":self.id,"rev":self.rev,"task":opt["task"],"draft":opt["draft"]})
        );
        if done {
            *self = Self {
                id: self.id + 1,
                rev: self.rev,
                ..Default::default()
            }
        }
    }
}
mod device;
fn main() {
    if std::env::args().nth(1).as_deref() == Some("--devices") {
        println!("{}", json!(device::devices()));
        return;
    }
    let lex = Lex::new();
    if std::env::args().nth(1).as_deref() == Some("--probe") {
        let command = "请执行 git checkout CodeHub";
        assert_eq!(corrected(&lex, command, &Value::Null), command);
        let model = std::env::args().nth(2).as_deref() == Some("model");
        let sample = json!({"rules":[{"from":"测试词","to":"AAW"}]});
        assert_eq!(corrected(&lex, "打开测试词", &sample), "打开AAW");
        if model {
            let engine = Engine(unsafe { init() });
            assert!(!engine.0.is_null());
            // 仓库公开的合成音频，仅验证稳定的中文前缀，避免绑定具体英文转写。
            let audio = pcm(include_bytes!("../tests/fixtures/terms4/test17.wav"));
            assert!(clean(&engine.decode(&audio)).contains("执行"));
        }
        println!(
            "{}",
            json!({"model":model,"commands":true,"dictionary":true})
        );
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("--serve") {
        return serve(lex);
    }
    if std::env::args().nth(1).as_deref() == Some("--replay") {
        let engine = Engine(unsafe { init() });
        assert!(!engine.0.is_null());
        println!("ready");
        for file in std::env::args().skip(2) {
            let mut seg = Segment::default();
            let audio = wav(&file);
            let start = Instant::now();
            for (i, f) in audio.chunks(320).enumerate() {
                std::thread::sleep(
                    Duration::from_millis((i + 1) as u64 * 20).saturating_sub(start.elapsed()),
                );
                seg.push(f, &engine, &lex, &Value::Null);
            }
            seg.push(&[], &engine, &lex, &Value::Null);
            println!("done")
        }
        return;
    }
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        println!(
            "{}",
            json!({"text":corrected(&lex,v["text"].as_str().unwrap_or(""),&v)})
        );
    }
}

use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
    mpsc,
};
fn serve(lex: Lex) {
    let (tx, rx) = mpsc::channel();
    let stop = Arc::new(AtomicU8::new(0));
    let signal = stop.clone();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            match v["op"].as_str() {
                Some("stop") => signal.store(1, Ordering::Release),
                Some("cancel") => signal.store(2, Ordering::Release),
                Some("start") => {
                    signal.store(0, Ordering::Release);
                    if tx.send(v).is_err() {
                        break;
                    }
                }
                _ => {}
            }
        }
        signal.store(2, Ordering::Release);
    });
    let mut engine = None;
    while let Ok(opt) = rx.recv() {
        let emit = |kind: &str, code: &str, level: f32| {
            println!(
                "{}",
                json!({"kind":kind,"code":code,"level":level,"task":opt["task"],"draft":opt["draft"]})
            )
        };
        let id = opt["device"].as_u64().map_or(u32::MAX, |v| v as u32);
        let timeout = opt["silence"].as_u64().unwrap_or(60).min(86400);
        let calibrate = opt["calibrate"] == true;
        let gate = if calibrate || opt["noise"] == false {
            0.
        } else {
            opt["gate"].as_f64().unwrap_or(0.001) as f32
        };
        let (frames, audio) = mpsc::sync_channel(200);
        let flag = stop.clone();
        let (levels, meter) = mpsc::sync_channel(1);
        let levels = (!calibrate).then_some(levels);
        let capture =
            std::thread::spawn(move || device::record(id, frames, &flag, timeout, gate, levels));
        if audio.recv().is_ok() {
            emit("recording", "", 0.);
            if calibrate {
                let mut energy = 0.0f64;
                let mut samples = 0;
                for frame in audio.iter().take(150) {
                    samples += frame.len();
                    energy += frame.iter().map(|x| (*x as f64).powi(2)).sum::<f64>()
                }
                stop.store(1, Ordering::Release);
                if samples >= 48000 {
                    emit(
                        "calibrated",
                        "",
                        (10. * (energy / samples as f64).max(1e-10).log10()) as f32,
                    )
                }
            } else {
                let task = opt["task"].clone();
                let draft = opt["draft"].clone();
                let reporter = std::thread::spawn(move || {
                    for level in meter {
                        println!(
                            "{}",
                            json!({"kind":"level", "code":"", "level":level, "task":task, "draft":draft})
                        );
                    }
                });
                let model = engine.get_or_insert_with(|| {
                    let p = unsafe { init() };
                    assert!(!p.is_null());
                    Engine(p)
                });
                let mut seg = Segment::default();
                for f in audio {
                    if stop.load(Ordering::Acquire) == 2 {
                        break;
                    }
                    seg.push(&f, model, &lex, &opt);
                }
                let _ = reporter.join();
                if stop.load(Ordering::Acquire) != 2 {
                    seg.push(&[], model, &lex, &opt)
                }
            }
        }
        match capture.join().unwrap_or(Err("device")) {
            Ok(()) => emit("done", "", 0.),
            Err(e) => emit("error", e, 0.),
        }
    }
}
