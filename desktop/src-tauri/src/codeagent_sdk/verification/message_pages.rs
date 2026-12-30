//! 验收核对消息结构、归属和游标，断言失败也不输出原始报文。
use super::{Probe, Value, json};
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
pub(super) struct MessagePage {
    pub data: Vec<Value>,
    cursor: Cursor,
}

#[derive(Deserialize)]
struct Cursor {
    // 字段必须存在，null 表示页边界。
    previous: Value,
    next: Value,
}

// 与 Desktop 回放所需字段一致，避免真实环境验收通过、切换时解析失败。
fn valid_message(row: &Value, session: &str, before: Option<&str>) -> bool {
    let info = &row["info"];
    let (Some(id), Some(parts)) = (info["id"].as_str(), row["parts"].as_array()) else {
        return false;
    };
    !id.is_empty()
        && Some(id) != before
        && info["sessionID"] == session
        && matches!(info["role"].as_str(), Some("user" | "assistant"))
        && parts.iter().all(|part| {
            part["id"].as_str().is_some_and(|v| !v.is_empty())
                && part["type"].as_str().is_some_and(|v| !v.is_empty())
                && part.get("sessionID").is_none_or(|v| v == session)
                // 合并回放时游标是外层 ID，片段仍引用同会话的原始条目。
                && part.get("messageID").is_none_or(|v| {
                    v.as_str().is_some_and(|source| {
                        !source.is_empty() && (source == id || part["sessionID"] == session)
                    })
                })
        })
}

impl Probe<'_> {
    pub(super) async fn message_page(
        &self,
        id: &str,
        limit: usize,
        before: Option<&str>,
    ) -> MessagePage {
        let mut params = json!({"sessionID":id,"limit":limit});
        if let Some(anchor) = before {
            params["before"] = json!(anchor);
        }
        let page: MessagePage = serde_json::from_value(self.call("session.messages", params).await)
            .unwrap_or_else(|_| panic!("消息接口格式不兼容"));
        let rows = &page.data;
        assert!(
            rows.len() <= limit && rows.iter().all(|row| valid_message(row, id, before)),
            "消息分页的条数、格式、归属或边界不正确"
        );
        let cursor = &page.cursor;
        assert!(
            (cursor.previous.is_null()
                || rows
                    .first()
                    .is_some_and(|m| m["info"]["id"] == cursor.previous))
                && (cursor.next.is_null()
                    || before.is_some()
                        && rows.last().is_some_and(|m| m["info"]["id"] == cursor.next)),
            "消息分页游标与消息 ID 不一致"
        );
        page
    }

    /// 在隔离小会话内将单条分页与整页对照，复用已发送的消息，不产生模型请求。
    pub(super) async fn check_pagination(&self, id: &str) -> Vec<Value> {
        let page = self.message_page(id, 20, None).await;
        let mut before = None;
        let mut seen = HashSet::new();
        for (index, expected) in page.data.iter().enumerate().rev() {
            let single = self.message_page(id, 1, before.as_deref()).await;
            let message = single.data.first().expect("消息分页出现意外空页");
            assert!(
                message["info"]["id"] == expected["info"]["id"]
                    && seen.insert(&expected["info"]["id"])
                    && single.cursor.next.is_null() == before.is_none()
                    && single.cursor.previous.is_null()
                        == (index == 0 && page.cursor.previous.is_null()),
                "消息分页的顺序、去重或终止条件不一致"
            );
            before = single.cursor.previous.as_str().map(str::to_owned);
        }
        page.data
    }
}

#[test]
fn message_probe_rejects_old_arrays_and_mismatched_parts() {
    let mut row = json!({
        "info": {"id":"m", "sessionID":"s", "role":"assistant"},
        "parts":[{"type":"text", "id":"p", "messageID":"m"}]
    });
    assert!(serde_json::from_value::<MessagePage>(json!([row])).is_err());
    assert!(serde_json::from_value::<MessagePage>(json!({"data":[row]})).is_err());
    assert!(valid_message(&row, "s", None));
    assert!(!valid_message(&row, "other", None));
    assert!(!valid_message(&row, "s", Some("m")));
    row["parts"][0]["messageID"] = json!("other");
    assert!(!valid_message(&row, "s", None));
    row["parts"][0]["sessionID"] = json!("s");
    assert!(valid_message(&row, "s", None));
    row["parts"][0]["sessionID"] = json!("foreign");
    assert!(!valid_message(&row, "s", None));
    row["parts"][0]["sessionID"] = json!("s");
    for invalid in [json!(null), json!(""), json!(1)] {
        row["parts"][0]["messageID"] = invalid;
        assert!(!valid_message(&row, "s", None));
    }
}
