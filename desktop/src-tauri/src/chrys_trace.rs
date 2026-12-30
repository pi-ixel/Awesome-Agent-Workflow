//! 按会话身份读取 Chrys 文件。只把轨迹需要的会话字段送到前端。
use crate::codeagent_trace::ordinary;
use serde::Serialize;
use serde_json::Value;
use std::{fs, io::Read, path::Path};

const FILE_LIMIT: u64 = 32 * 1024 * 1024;
const SESSION_LIMIT: u64 = 64 * 1024 * 1024;

#[derive(Default, Serialize)]
pub struct Archive {
    snapshot: Option<Value>,
    events: Vec<Value>,
    children: Vec<Value>,
    partial: bool,
}

fn bounded(path: &Path, remaining: &mut u64) -> Result<Vec<u8>, String> {
    if !ordinary(path, false) {
        return Err("轨迹文件不可读".into());
    }
    let limit = FILE_LIMIT.min(*remaining);
    let file = fs::File::open(path).map_err(|_| "轨迹文件不可读")?;
    if file.metadata().map_err(|_| "无法读取轨迹大小")?.len() > limit {
        return Err("轨迹超过读取上限".into());
    }
    let mut data = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| "轨迹读取失败")?;
    if data.len() as u64 > limit {
        return Err("轨迹超过读取上限".into());
    }
    *remaining -= data.len() as u64;
    Ok(data)
}

fn snapshot(path: &Path, remaining: &mut u64) -> Result<Value, String> {
    serde_json::from_slice(&bounded(path, remaining)?)
        .map_err(|_| "会话快照暂不可读，请刷新重试".into())
}

fn project_snapshot(mut value: Value) -> Value {
    if let Some(meta) = value["meta"].as_object_mut() {
        meta.retain(|key, _| {
            matches!(
                key.as_str(),
                "session_id"
                    | "primary_cwd"
                    | "parent_session_id"
                    | "invocation_id"
                    | "parent_provider_call_id"
                    | "parent_event_call_id"
                    | "agent_display_name"
                    | "agent_profile"
                    | "status"
                    | "created_at"
                    | "ended_at"
            )
        });
    }
    if let Some(state) = value["state"].as_object_mut() {
        state.retain(|key, _| {
            matches!(
                key.as_str(),
                "messages" | "compressed_msgs" | "chrys_trajectory" | "chrys_mutations"
            )
        });
        if let Some(m) = state
            .get_mut("chrys_mutations")
            .and_then(Value::as_object_mut)
        {
            m.retain(|key, _| key == "turns");
        }
        if let Some(t) = state
            .get_mut("chrys_trajectory")
            .and_then(Value::as_object_mut)
        {
            t.retain(|key, _| key == "turn_log");
        }
    }
    value
}

fn cwd_key(value: &str) -> String {
    let path = value.trim().trim_end_matches(['/', '\\']);
    if cfg!(windows) {
        path.replace('\\', "/").to_lowercase()
    } else {
        path.to_owned()
    }
}

fn load(root: &Path, id: &str, cwd: &str) -> Result<Archive, String> {
    let hex = id.replace('-', "");
    if !(12..=36).contains(&id.len())
        || hex.len() < 12
        || !hex.bytes().all(|b| b.is_ascii_hexdigit())
        || cwd.is_empty()
    {
        return Err("会话标识无效".into());
    }
    let dir = root.join(&hex[..12]);
    let mut result = Archive::default();
    if !ordinary(root, true) || !ordinary(&dir, true) {
        return Ok(result);
    }
    let path = dir.join("session.json");
    if !path.try_exists().map_err(|_| "无法访问会话快照")? {
        return Ok(result);
    }
    let mut remaining = SESSION_LIMIT;
    let main = snapshot(&path, &mut remaining)?;
    let meta = &main["meta"];
    if meta["session_id"].as_str() != Some(id)
        || !meta["primary_cwd"]
            .as_str()
            .is_some_and(|s| cwd_key(s) == cwd_key(cwd))
    {
        return Err("会话或项目与轨迹不匹配".into());
    }
    result.snapshot = Some(project_snapshot(main));
    let trajectory = dir.join("trajectory");
    let path = trajectory.join("events.jsonl");
    if ordinary(&trajectory, true) && path.exists() {
        match bounded(&path, &mut remaining) {
            Ok(bytes) => {
                for (index, line) in bytes.split_inclusive(|&b| b == b'\n').enumerate() {
                    if index >= 50000 {
                        result.partial = true;
                        break;
                    }
                    if line.iter().all(u8::is_ascii_whitespace) {
                        continue;
                    }
                    let Ok(event) = serde_json::from_slice::<Value>(line) else {
                        result.partial = true;
                        continue;
                    };
                    if event["session_id"].as_str() != Some(id) {
                        result.partial = true;
                        continue;
                    }
                    if matches!(
                        event["event_type"].as_str(),
                        Some(
                            "turn.started"
                                | "turn.finished"
                                | "model.exchange.started"
                                | "model.exchange.finished"
                                | "tool.operation.started"
                                | "tool.operation.finished"
                                | "sub_agent.started"
                                | "sub_agent.finished"
                        )
                    ) {
                        result.events.push(event);
                    }
                }
            }
            Err(_) => result.partial = true,
        }
    }
    let children = dir.join("sub_agents");
    if !ordinary(&children, true) {
        return Ok(result);
    }
    let entries = |p: &Path| fs::read_dir(p).map_err(|_| "子代理目录不可读");
    let Ok(groups) = entries(&children) else {
        result.partial = true;
        return Ok(result);
    };
    let mut count = 0;
    for (index, group) in groups.enumerate() {
        if index >= 256 {
            result.partial = true;
            break;
        }
        let Ok(group) = group else {
            result.partial = true;
            continue;
        };
        if !ordinary(&group.path(), true) {
            continue;
        }
        let Ok(files) = entries(&group.path()) else {
            result.partial = true;
            continue;
        };
        for file in files {
            let Ok(file) = file else {
                result.partial = true;
                continue;
            };
            let path = file.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            count += 1;
            if count > 256 {
                result.partial = true;
                return Ok(result);
            }
            match snapshot(&path, &mut remaining) {
                Ok(child) if child["meta"]["parent_session_id"].as_str() == Some(id) => {
                    result.children.push(project_snapshot(child))
                }
                _ => result.partial = true,
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn chrys_trace(session_id: String, cwd: String) -> Result<Archive, String> {
    let root = crate::commands::user_data_dir("chrys".into(), "sessions".into())?;
    tauri::async_runtime::spawn_blocking(move || load(Path::new(&root), &session_id, &cwd))
        .await
        .map_err(|_| "轨迹读取中断".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;
    #[test]
    fn checks_identity_and_isolates_damaged_and_foreign_records() {
        let temp = tempfile::tempdir().unwrap();
        let id = "12345678-1234-0000-0000-000000000000";
        let dir = temp.path().join("123456781234");
        fs::create_dir_all(dir.join("trajectory")).unwrap();
        fs::write(dir.join("session.json"), json!({"meta":{"session_id":id,"primary_cwd":"project"},"state":{"messages":[],"unrelated":"private"}}).to_string()).unwrap();
        let mut events = fs::File::create(dir.join("trajectory/events.jsonl")).unwrap();
        for sid in [id, "foreign"] {
            writeln!(
                events,
                "{}",
                json!({"session_id":sid,"event_type":"turn.started"})
            )
            .unwrap();
        }
        write!(events, "{{").unwrap();
        let result = load(temp.path(), id, "project").unwrap();
        assert!(result.partial);
        assert_eq!(result.events.len(), 1);
        assert!(result.snapshot.unwrap()["state"].get("unrelated").is_none());
        assert!(load(temp.path(), id, "other").is_err());
        assert!(load(temp.path(), "../session.json", "project").is_err());
    }
}
