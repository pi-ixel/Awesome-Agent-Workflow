//! 只在听写定稿时处理整条口令。原始转写与用户词典都不做近音替换。
use regex::Regex;
use std::sync::LazyLock;

// 中文模型常把 Maven 听成 Marvin。复听时两种读音同时参与搜索。
const PHRASES: &[&str] = &[
    "Maven clean install。",
    "Maven clean package。",
    "Maven install。",
    "Maven package。",
    "Maven test。",
    "Marvin clean install。",
    "Marvin clean package。",
    "Marvin install。",
    "Marvin package。",
    "Marvin test。",
];

static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^(?:请|麻烦)?(?:帮我)?(?:现在|接下来|然后|重新|先|再|在)?",
        r"(?:执行|运行|使用|用|跑)?(?:一下|一次)?[，,]? *",
    ))
    .unwrap()
});
static COMMAND: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^(?<tool>maven|mvn|marvin|modern|[麻马梅麦]文|[那完梅]温|没[问温稳]|麻烦) *",
        r"(?:(?<clean>clean(?:ed|ing)?|[克库]林) *)?",
        r"(?<phase>clean|validate|compile|test|package|verify|install|deploy)(?<extra>是|er|ing|ofit)?$",
    ))
    .unwrap()
});

// 近音只触发复听，不能决定目标。没有工具读音的短祈使句只用默认权重复核。
static HOMOPHONE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:麻烦|[麻马梅麦]文|[那完梅没]温)[一-鿿]{2,6}$").unwrap());
static SHORT_REQUEST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[一-鿿]{4,6}$").unwrap());
static TRANSCRIBED_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^马文·[一-鿿]{2,4}$").unwrap());

#[derive(Clone, Copy, PartialEq)]
enum Hearing {
    Literal,
    Alias,
    Phonetic,
    Unclear,
}

struct Clause<'a> {
    prefix: &'a str,
    punct: &'a str,
    goals: Option<String>,
    hearing: Hearing,
    clean_hint: Option<&'static str>,
}

impl<'a> Clause<'a> {
    fn parse(text: &'a str, paired: bool) -> Option<Self> {
        let prefix = PREFIX.find(text)?.as_str();
        let rest = &text[prefix.len()..];
        let stem = rest.trim_end_matches(['。', '.', '，', ',', '！', '!', '？', '?']);
        let punct = &rest[stem.len()..];
        let body = stem.to_ascii_lowercase();
        let imperative = prefix.contains("执行") || prefix.contains("运行");
        let mut clean_hint = None;
        let (goals, hearing) = if let Some(m) = COMMAND.captures(&body) {
            let phase = &m["phase"];
            let clean = m.name("clean").map(|s| s.as_str());
            if phase == "clean" && clean.is_some() {
                return None;
            }
            // install 后的附加音节只用来发起复听，不能直接截断英文标识符。
            if let Some(extra) = m.name("extra")
                && (phase != "install"
                    || (extra.as_str() != "是" && !(imperative && clean.is_some())))
            {
                return None;
            }
            let hearing = match &m["tool"] {
                "modern" if !paired => return None,
                _ if m.name("extra").is_some() || matches!(clean, Some("克林" | "库林")) => {
                    Hearing::Phonetic
                }
                "maven" | "mvn" => Hearing::Literal,
                "marvin" => Hearing::Alias,
                _ => Hearing::Phonetic,
            };
            let goals = if clean.is_some() {
                // 英文目标完整时只需强化工具名。clean 自身被听成中文时也提示近音读法。
                if hearing == Hearing::Phonetic {
                    clean_hint = Some(if clean == Some("clean") && m.name("extra").is_none() {
                        "Maven clean"
                    } else {
                        "Marvin clean"
                    });
                }
                format!("clean {phase}")
            } else {
                phase.to_owned()
            };
            (Some(goals), hearing)
        } else if (imperative && HOMOPHONE.is_match(&body))
            || TRANSCRIBED_NAME.is_match(&body)
            || (paired
                && body.starts_with("modern")
                && body.bytes().all(|c| c.is_ascii_alphabetic()))
        {
            (None, Hearing::Phonetic)
        } else if imperative && SHORT_REQUEST.is_match(&body) {
            (None, Hearing::Unclear)
        } else {
            return None;
        };
        Some(Self {
            prefix,
            punct,
            goals,
            hearing,
            clean_hint,
        })
    }

    fn accepts(&self, candidate: &Self) -> bool {
        if !matches!(candidate.hearing, Hearing::Literal | Hearing::Alias)
            || candidate.prefix != self.prefix
        {
            return false;
        }
        // 已有明确目标时，禁止复听切换操作、添加或遗漏 clean。
        if let Some(expected) = &self.goals {
            return candidate.goals.as_ref() == Some(expected);
        }
        match candidate.goals.as_deref() {
            Some("clean install" | "clean package") => true,
            Some("install" | "package" | "test") => self.hearing == Hearing::Phonetic,
            _ => false,
        }
    }

    fn format(&self, goals: &str, single: bool) -> String {
        let prefix = self.prefix.trim_end();
        if prefix.is_empty() && single {
            return format!("mvn {goals}");
        }
        let space = if prefix.is_empty() { "" } else { " " };
        format!("{prefix}{space}mvn {goals}{}", self.punct)
    }
}

pub struct Request<'a> {
    clauses: Vec<Clause<'a>>,
}

impl<'a> Request<'a> {
    pub fn parse(raw: &'a str) -> Option<Self> {
        let clauses = match raw.find("然后").filter(|&i| i > 0) {
            Some(i) => vec![
                Clause::parse(&raw[..i], true)?,
                Clause::parse(&raw[i..], true)?,
            ],
            None => vec![Clause::parse(raw, false)?],
        };
        // 连说两条时，至少要听清其中一条的目标。
        if clauses.len() > 1 && clauses.iter().all(|c| c.goals.is_none()) {
            return None;
        }
        Some(Self { clauses })
    }

    pub fn resolve(self, pass: tinyasr::Transcription<'_>) -> Option<String> {
        let clauses = &self.clauses;
        let single = clauses.len() == 1;
        if clauses.iter().all(|c| c.hearing == Hearing::Literal) {
            return clauses
                .iter()
                .map(|c| Some(c.format(c.goals.as_deref()?, single)))
                .collect();
        }
        // 一段最多复用编码搜索一次。只有首轮已有 clean 的读音才给它单独加权。
        let mut hints = PHRASES.to_vec();
        hints.extend(clauses.iter().filter_map(|c| c.clean_hint));
        let score = if clauses.iter().any(|c| c.hearing == Hearing::Phonetic) {
            2.5
        } else {
            tinyasr::DEFAULT_CONTEXT_SCORE
        };
        let words = pass.rescore_phrases(&hints, score)?;
        let text: String = words.into_iter().map(|w| w.text).collect();
        let revised = Request::parse(&text)?;
        if revised.clauses.len() != clauses.len() {
            return None;
        }

        // 复听必须给出完整英文命令，保留原句的前缀、标点和首轮已经听清的目标（包括 clean）。
        let mut result = String::new();
        for (heard, candidate) in clauses.iter().zip(revised.clauses) {
            if !heard.accepts(&candidate) {
                return None;
            }
            result.push_str(&heard.format(candidate.goals.as_deref()?, single));
        }
        Some(result)
    }
}
