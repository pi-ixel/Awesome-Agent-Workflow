use super::{Failure, Result};
use reqwest::header::HeaderValue;
use serde_json::Value;
use std::{io::ErrorKind, path::Path};
use tokio::io::AsyncReadExt;

const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_TOKEN_BYTES: usize = 16 * 1024;

pub(super) async fn read(home: &Path) -> Result<HeaderValue> {
    let file = tokio::fs::File::open(crate::codeagent_config::root(home).map_err(|_| Failure::codeagent_unreadable())?.join(".credentials.json"))
        .await
        .map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                Failure::codeagent_login()
            } else {
                Failure::codeagent_unreadable()
            }
        })?;
    let mut raw = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut raw)
        .await
        .map_err(|_| Failure::codeagent_unreadable())?;
    if raw.len() as u64 > MAX_FILE_BYTES {
        return Err(Failure::codeagent_unreadable());
    }
    let file = serde_json::from_slice(&raw).map_err(|_| Failure::codeagent_unreadable())?;
    select(&file, chrono::Utc::now().timestamp_millis())
}

fn is_production(environment: Option<&Value>) -> bool {
    environment.is_none_or(|value| {
        value.is_null()
            || value.as_str().is_some_and(|name| {
                matches!(
                    name.trim().to_ascii_lowercase().as_str(),
                    "prod" | "production"
                )
            })
    })
}

fn select(file: &Value, now: i64) -> Result<HeaderValue> {
    if !file.is_object() {
        return Err(Failure::codeagent_unreadable());
    }
    let mut invalid = false;
    let mut other_environment = false;
    for (source, field, expiry) in [
        ("devUCOAuth", "accessToken", "expiresAt"),
        ("idaasOAuth", "xAuthToken", "xAuthExpires"),
        ("idaasOAuth", "accessToken", "expiresAt"),
    ] {
        let Some(record) = file.get(source).filter(|value| !value.is_null()) else {
            continue;
        };
        if !record.is_object() {
            invalid = true;
            continue;
        }
        let Some(candidate) = record.get(field).filter(|value| !value.is_null()) else {
            continue;
        };
        let Some(candidate) = candidate.as_str() else {
            invalid = true;
            continue;
        };
        let candidate = candidate.trim();
        if candidate.is_empty() {
            continue;
        }
        if !is_production(file.get("env")) || !is_production(record.get("env")) {
            other_environment = true;
            continue;
        }
        if let Some(value) = record.get(expiry).filter(|value| !value.is_null()) {
            let Some(expires_at) = value.as_i64() else {
                invalid = true;
                continue;
            };
            if expires_at <= now {
                continue;
            }
        }
        if candidate.len() <= MAX_TOKEN_BYTES * 2
            && let Some(header) = crate::codeagent_credit::codeagent_token_header(candidate)
            && header.as_bytes().len() <= MAX_TOKEN_BYTES
        {
            return Ok(header);
        }
        invalid = true;
    }
    if other_environment {
        return Err(Failure::new(
            "codeagent_login",
            "请切换到生产环境登录 CodeAgent，然后重试",
        ));
    }
    if invalid {
        return Err(Failure::codeagent_unreadable());
    }
    Err(Failure::codeagent_login())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn selects_first_valid_candidate_and_keeps_header_sensitive() {
        let file = json!({
            "devUCOAuth": {"accessToken":"first", "expiresAt":20, "env":"prod"},
            "idaasOAuth": {"xAuthToken":"second", "accessToken":"third"}
        });
        let header = select(&file, 19).unwrap();
        assert_eq!(header, "first");
        assert!(header.is_sensitive());
        assert_eq!(select(&file, 20).unwrap(), "second");
        let file = json!({
            "devUCOAuth": {"accessToken":"AQAAANCMnd8BFdER!"},
            "idaasOAuth": {"xAuthToken":"", "accessToken":"third"}
        });
        assert_eq!(select(&file, 20).unwrap(), "third");
    }

    #[test]
    fn blocks_nonproduction_and_distinguishes_invalid_from_signed_out() {
        let fixture = |environment| {
            json!({
                "devUCOAuth":{"accessToken":"test-token","env":environment}
            })
        };
        let failure = select(&fixture("beta"), 1).unwrap_err();
        assert!(failure.message.contains("生产环境"));
        assert_eq!(select(&fixture("prod"), 1).unwrap(), "test-token");
        assert_eq!(
            select(
                &json!({"idaasOAuth":{"accessToken":"x","expiresAt":false}}),
                1
            )
            .unwrap_err()
            .message,
            Failure::codeagent_unreadable().message
        );
        assert_eq!(
            select(&json!({"devUCOAuth":{"accessToken":"x","expiresAt":1}}), 1)
                .unwrap_err()
                .message,
            Failure::codeagent_login().message
        );
    }

    #[tokio::test]
    async fn reads_latest_fixture_and_limits_invalid_files() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join(".cac");
        let path = folder.join(".credentials.json");
        assert_eq!(
            read(home.path()).await.unwrap_err().message,
            Failure::codeagent_login().message
        );
        tokio::fs::create_dir(&folder).await.unwrap();
        for token in ["first", "second"] {
            tokio::fs::write(
                &path,
                json!({"idaasOAuth":{"accessToken":token}}).to_string(),
            )
            .await
            .unwrap();
            assert_eq!(read(home.path()).await.unwrap(), token);
        }
        for content in [b"{".to_vec(), vec![b' '; MAX_FILE_BYTES as usize + 1]] {
            tokio::fs::write(&path, content).await.unwrap();
            assert_eq!(
                read(home.path()).await.unwrap_err().message,
                Failure::codeagent_unreadable().message
            );
        }
    }
}
