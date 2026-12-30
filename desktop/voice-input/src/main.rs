mod maven;
mod scheduling;
mod terminology;
use regex::{Captures, Regex};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead},
    time::{Duration, Instant},
};
struct Engine(tinyasr::Models, tinyasr::Vad);
impl Engine {
    fn new() -> Self {
        let mut models = tinyasr::Models::load_file("tinyasr/zh.tzf", "tinyasr/silero_vad.onnx")
            .expect("加载 TinyASR 中文模型失败");
        models.set_threads(std::thread::available_parallelism().map_or(1, |n| n.get().min(2)));
        // Session 不公开内部 VAD 状态，独立读取同一份权重判定实时停顿。
        let vad =
            tinyasr::Vad::from_onnx(&std::fs::read("tinyasr/silero_vad.onnx").expect("缺少 VAD"))
                .expect("无法加载 VAD");
        Self(models, vad)
    }
    // 只在听写定稿时规范命令。文本纠错器仍然保护命令、路径和参数。
    fn dictate<'m>(
        &'m self,
        pass: Option<tinyasr::Transcription<'m>>,
        audio: &[f32],
        correct: bool,
    ) -> String {
        let mut pass = pass.unwrap_or_else(|| {
            let mut file = tinyasr::Transcription::new(&self.0, "zh", 4).expect("中文模型不兼容");
            file.push(audio);
            file
        });
        if correct {
            pass.finish_for_rescore();
        } else {
            pass.finish();
        }
        let raw: String = pass.by_ref().flatten().map(|w| w.text).collect();
        if !correct {
            return raw;
        }
        if let Some(request) = maven::Request::parse(&raw) {
            return request.resolve(pass).unwrap_or(raw);
        }
        let stem = raw.trim_end_matches(['。', '.', '！', '!', '？', '?']);
        let Some((pos, verb)) = stem
            .rmatch_indices("运行")
            .next()
            .or_else(|| stem.rmatch_indices("执行").next())
        else {
            return raw;
        };
        if !matches!(
            &stem[..pos],
            "" | "请" | "帮我" | "请帮我" | "现在" | "接下来" | "然后" | "重新" | "再" | "在"
        ) {
            return raw;
        }
        let mut prefix = &stem[..pos + verb.len()];
        if stem[prefix.len()..].starts_with("一次") {
            prefix = &stem[..prefix.len() + "一次".len()];
        }
        let heard = stem[prefix.len()..].trim().to_ascii_lowercase();
        if !heard
            .chars()
            .all(|c| c.is_ascii_alphabetic() || c == ' ' || c == '给')
        {
            return raw;
        }
        const COMMANDS: [&str; 9] = [
            "git status",
            "git diff",
            "git log",
            "git pull",
            "git push",
            "git commit",
            "git checkout",
            "npm test",
            "cargo check",
        ];
        let matches = |text: &str| COMMANDS.iter().find(|cmd| clean(cmd) == text);
        if let Some(cmd) = matches(&clean(&heard)) {
            return format!("{prefix} {cmd}{}", &raw[stem.len()..]);
        }
        // 需要声学证据支持子命令，且第二次解码必须给出完整的独立命令。
        let compact = heard.replace(' ', "");
        let Some(sub) = ["git", "get", "给", "gap"]
            .iter()
            .find_map(|head| compact.strip_prefix(head))
        else {
            return raw;
        };
        let sub = if sub == "different" { "diff" } else { sub };
        if !COMMANDS
            .iter()
            .any(|cmd| cmd.strip_prefix("git ") == Some(sub))
        {
            return raw;
        }
        // 同一段音频仅更换搜索提示。分段或无编码时沿用原复核路径。
        let phrases = COMMANDS.map(|s| format!("{s}。"));
        let hints = phrases.each_ref().map(String::as_str);
        let words = pass.rescore_phrases(&hints, 1.3).unwrap_or_else(|| {
            let mut file = tinyasr::Transcription::new(&self.0, "zh", 4).expect("中文模型不兼容");
            file.set_context_phrases(&hints, 1.3);
            file.push(audio);
            file.finish();
            file.flatten().collect()
        });
        let candidate: String = words.into_iter().map(|w| w.text).collect();
        if let Some(suffix) = candidate.strip_prefix(prefix) {
            if let Some(cmd) = matches(&clean(suffix)) {
                if cmd.strip_prefix("git ") == Some(sub) {
                    return format!("{prefix} {cmd}{}", &raw[stem.len()..]);
                }
            }
        }
        raw
    }
    fn decode(&self, x: &[f32]) -> String {
        let mut file = tinyasr::Transcription::new(&self.0, "zh", 4).expect("中文模型不兼容");
        file.push(x);
        file.finish();
        file.flatten().map(|word| word.text).collect()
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
struct Segment<'m> {
    stream: Option<tinyasr::Session<'m>>,
    committed: String,
    streamed: usize,
    final_pass: Option<tinyasr::Transcription<'m>>,
    vad_state: tinyasr::VadState,
    analyzed: usize,
    voiced: bool,
    quiet_chunks: usize,
    audio: Vec<f32>,
    last: usize,
    pending: Option<String>,
    prev: String,
    id: u64,
    rev: u64,
}
impl<'m> Segment<'m> {
    fn push(&mut self, frame: &[f32], engine: &'m Engine, lex: &Lex, opt: &Value) {
        let end = frame.is_empty();
        if frame.iter().any(|v| v.abs() > 0.009) {
            self.last = self.audio.len() + frame.len();
            self.pending = None;
        }
        if self.last == 0 {
            self.audio.extend_from_slice(frame);
            let discard = self.audio.len().saturating_sub(3200);
            self.audio.drain(..discard);
            return;
        }
        self.audio.extend_from_slice(frame);
        let n = self.audio.len();
        let gap = n - self.last;
        // TinyASR 的 Silero 接口固定使用 32 ms，采集帧为 20 ms。保留未消费的样本。
        while self.analyzed + 512 <= n {
            let frame = &self.audio[self.analyzed..self.analyzed + 512];
            let p = engine.1.chunk(&mut self.vad_state, frame);
            self.analyzed += 512;
            self.voiced |= p > 0.5;
            self.quiet_chunks = if p < 0.25 { self.quiet_chunks + 1 } else { 0 };
        }
        // 沿用完整解码器的分块音频和 VAD 进度。不能直接提交预览的贪心结果。
        if self.pending.is_none() && self.voiced {
            let pass = match &mut self.final_pass {
                Some(pass) => {
                    pass.push(frame);
                    pass
                }
                None => {
                    let mut pass =
                        tinyasr::Transcription::new(&engine.0, "zh", 4).expect("中文模型不兼容");
                    pass.push(&self.audio);
                    self.final_pass.insert(pass)
                }
            };
            // next 推进 VAD。若内部已经切段或跳过前导音频，退回原有整段路径。
            if n % 3200 == 0
                && (pass.next().is_some() || tinyasr::Transcription::position(pass) != 0.0)
            {
                self.final_pass = None;
            }
        }
        // 没有语义结束头时，只对已识别、有句末标点且连续安静的片段提前提交。
        let fast = gap >= 4480
            && self.voiced
            && self.quiet_chunks >= 3
            && self.pending.as_ref().is_some_and(|s| {
                s.ends_with(['。', '！', '？', '!', '?', '.']) && !s.ends_with("...")
            });
        let done = end || fast || gap >= 6400 || n >= 128000;
        // 短暂停顿时先算定稿，恢复说话则废弃候选。只让外层分段器提交文字。
        if self.pending.is_none() && (gap >= 1600 || done) {
            if let (Some(pass), Some(stream)) = (&mut self.final_pass, &self.stream) {
                pass.reuse_frontend(stream);
            }
            self.pending =
                Some(engine.dictate(self.final_pass.take(), &self.audio, opt["correct"] != false));
        }
        let raw = if done {
            self.pending.take().unwrap()
        } else {
            // 停顿时优先计算定稿。语音恢复后一次补入尚未送给流式识别器的帧。
            if gap > 0 {
                return;
            }
            let stream = self.stream.get_or_insert_with(|| {
                let start = Instant::now();
                let mut session = tinyasr::Session::new(
                    &engine.0,
                    "zh",
                    tinyasr::Options {
                        clock: Some(Box::new(move || start.elapsed().as_secs_f64())),
                        low_cpu: true,
                        beam: 4,
                        ..Default::default()
                    },
                )
                .expect("无法启动中文流式识别");
                session.retain_frontend();
                session
            });
            let mut update = None;
            let frames = &self.audio[self.streamed..];
            self.streamed = n;
            for event in stream.push(frames) {
                use tinyasr::Event;
                let replace = matches!(event, tinyasr::Event::Replace(_));
                match event {
                    Event::Commit(words) | Event::Replace(words) => {
                        if replace {
                            self.committed.clear();
                        }
                        self.committed.extend(words.into_iter().map(|w| w.text));
                        update = Some(self.committed.clone());
                    }
                    Event::Partial { open, tail } => {
                        let mut text = self.committed.clone();
                        text.extend(open.into_iter().chain(tail).map(|w| w.text));
                        update = Some(text);
                    }
                    Event::Eou { .. } => {}
                }
            }
            let Some(preview) = update else { return };
            preview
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
            if text.is_empty() || text == self.prev {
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
            let engine = Engine::new();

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
    if std::env::args().nth(1).as_deref() == Some("--transcribe") {
        let engine = Engine::new();
        for file in std::env::args().skip(2) {
            println!("{}", engine.decode(&wav(&file)));
        }
        return;
    }
    let mode = std::env::args().nth(1);
    if matches!(mode.as_deref(), Some("--replay" | "--replay-raw")) {
        let _priority = scheduling::Dictation::begin();
        let opts = json!({"correct":mode.as_deref()!=Some("--replay-raw")});
        let engine = Engine::new();

        println!("ready");
        for file in std::env::args().skip(2) {
            let mut seg = Segment::default();
            let audio = wav(&file);
            let start = Instant::now();
            for (i, f) in audio.chunks(320).enumerate() {
                std::thread::sleep(
                    Duration::from_millis((i + 1) as u64 * 20).saturating_sub(start.elapsed()),
                );
                seg.push(f, &engine, &lex, &opts);
            }
            seg.push(&[], &engine, &lex, &opts);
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
                let _priority = scheduling::Dictation::begin();
                let model = engine.get_or_insert_with(Engine::new);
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

#[cfg(test)]
mod encoder_tests {
    use super::*;

    #[test]
    #[ignore = "requires staged Chinese model"]
    fn rescoring_matches_fresh_beam_search() {
        let m = tinyasr::Models::load_file("dist/tinyasr/zh.tzf", "dist/tinyasr/silero_vad.onnx")
            .unwrap();
        for n in [16, 17] {
            let audio = wav(&format!("tests/fixtures/terms4/test{n}.wav"));
            let hints = ["git status。", "git diff。"];
            let mut first = tinyasr::Transcription::new(&m, "zh", 4).unwrap();
            first.push(&audio);
            first.finish_for_rescore();
            let raw: Vec<_> = first.by_ref().flatten().collect();
            let mut reference = tinyasr::Transcription::new(&m, "zh", 4).unwrap();
            reference.push(&audio);
            reference.finish();
            assert_eq!(raw, reference.flatten().collect::<Vec<_>>());
            let start = Instant::now();
            let mut second = tinyasr::Transcription::new(&m, "zh", 4).unwrap();
            second.set_context_phrases(&hints, 1.3);
            second.push(&audio);
            second.finish();
            let expected = second.flatten().collect::<Vec<_>>();
            let full = start.elapsed();
            let start = Instant::now();
            let rescored = first.rescore_phrases(&hints, 1.3).unwrap();
            eprintln!("test{n} full {full:?}, rescore {:?}", start.elapsed());
            assert_eq!(rescored, expected);
        }
        let phrase = wav("tests/fixtures/terms4/test16.wav");
        let mut multi = tinyasr::Transcription::new(&m, "zh", 4).unwrap();
        multi.push(&phrase);
        multi.push(&vec![0.; 64_000]);
        multi.push(&phrase);
        multi.finish_for_rescore();
        assert!(multi.by_ref().count() > 1);
        assert!(multi.rescore_phrases(&["git status。"], 1.3).is_none());
        let mut silent = tinyasr::Transcription::new(&m, "zh", 4).unwrap();
        silent.push(&[0.; 16000]);
        silent.finish_for_rescore();
        assert!(silent.next().is_none());
        assert!(silent.rescore_phrases(&["git status。"], 1.3).is_none());
    }
}
