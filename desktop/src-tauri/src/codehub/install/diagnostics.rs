//! 同一次检测、安装和验证共用操作编号。只记录约定的字段，原始命令输出不进入公共日志。
use serde::Serialize;
use serde_json::{Value, json};
use std::{io, time::Instant};

type LogWriter<'a> = dyn Fn(&str, &str, &str, Value) + Sync + 'a;

pub(super) struct InstallLog<'a> {
    id: String,
    started: Instant,
    write: &'a LogWriter<'a>,
}

impl<'a> InstallLog<'a> {
    pub(super) fn new(write: &'a LogWriter<'a>) -> Self {
        Self {
            id: format!("codehub-install-{}", uuid::Uuid::new_v4()),
            started: Instant::now(),
            write,
        }
    }

    pub(super) fn record(&self, level: &str, stage: &str, message: &str, mut fields: Value) {
        fields["operationId"] = json!(self.id);
        fields["stage"] = json!(stage);
        fields["durationMs"] = json!(self.started.elapsed().as_millis());
        (self.write)(level, "codehub-install", message, fields);
    }
}

// 只向界面返回原有的失败类别，细分原因留在诊断中。
#[derive(Debug)]
pub(super) struct Failure {
    pub kind: &'static str,
    pub fields: Value,
}

impl Failure {
    pub(super) fn new(kind: &'static str, reason: &'static str) -> Self {
        Self {
            kind,
            fields: json!({ "reason": reason }),
        }
    }

    pub(super) fn io(kind: &'static str, reason: &'static str, error: io::Error) -> Self {
        Self {
            kind,
            fields: json!({ "reason": reason, "osCode": error.raw_os_error() }),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "reason",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(super) enum ProbeFailure {
    NotFound,
    InvalidCommand,
    Spawn { os_code: Option<i32> },
    Timeout,
    Read,
    Exit { exit_code: Option<i32> },
    InvalidOutput,
    InvalidPrefix,
}

// npm 新旧版本分别用 npm error code 和 npm ERR! code。拒绝任意错误正文、路径及未知值。
pub(super) fn npm_issue(line: &str) -> Option<(String, &'static str)> {
    let mut words = line.split_whitespace();
    if words.next()? != "npm"
        || !matches!(words.next()?, "error" | "ERR!")
        || words.next()? != "code"
    {
        return None;
    }
    let code = words.next()?;
    let category = match code {
        "EACCES" | "EPERM" | "EROFS" => "文件权限",
        "EBUSY" | "EEXIST" | "ENOTEMPTY" => "文件占用或冲突",
        "ENOENT" | "ENOTDIR" => "文件或目录不存在",
        "ENOSPC" => "磁盘空间不足",
        "ENOTFOUND" | "EAI_AGAIN" => "域名解析",
        "ETIMEDOUT" | "ESOCKETTIMEDOUT" | "ERR_SOCKET_TIMEOUT" => "网络超时",
        "ECONNREFUSED" | "ECONNRESET" | "ENETUNREACH" | "EHOSTUNREACH" => "网络连接",
        "E401" | "E403" | "ENEEDAUTH" => "仓库认证或权限",
        "E407" => "代理认证",
        "E404" | "ETARGET" => "包或版本不存在",
        "E500" | "E502" | "E503" | "E504" => "仓库服务异常",
        "SELF_SIGNED_CERT_IN_CHAIN"
        | "DEPTH_ZERO_SELF_SIGNED_CERT"
        | "CERT_HAS_EXPIRED"
        | "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"
        | "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
        | "ERR_TLS_CERT_ALTNAME_INVALID" => "证书校验",
        "EINTEGRITY" => "包完整性校验",
        "EBADENGINE" | "EBADPLATFORM" | "ERESOLVE" => "运行环境或依赖不兼容",
        _ => return None,
    };
    Some((code.to_owned(), category))
}
