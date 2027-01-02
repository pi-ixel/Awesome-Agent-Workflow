use super::*;
use std::io::Write;
fn request(action: &str) -> Request {
    Request {
        cwd: "D:/项目".into(),
        session_id: "s-1".into(),
        action: action.into(),
        source: Some("main".into()),
        offset: None,
        fingerprint: None,
        block: None,
        blocks: None,
        ranges: None,
        end: None,
        max_rows: None,
    }
}
#[test]
fn reads_only_verified_committed_lines_and_fetches_selected_block() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("projects");
    let project = root.join(crate::codeagent_history::project_slug("D:/项目"));
    fs::create_dir_all(&project).unwrap();
    let path = project.join("s-1.jsonl");
    let header = json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/项目"});
    let row = json!({"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","name":"Edit","id":"c","input":{"file_path":"a","sentinel":"detail-only"}}]}});
    let full = format!("{header}\ninvalid\n{row}\n");
    fs::write(&path, format!("{full}{{")).unwrap();
    let sub = project.join("s-1/subagents");
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("agent-one.jsonl"), "").unwrap();
    fs::write(sub.join("agent-acompact-no.jsonl"), "").unwrap();
    let listing = read_trace(&root, request("sources")).unwrap();
    assert_eq!(listing["sources"].as_array().unwrap().len(), 2);
    let page = read_trace(&root, request("page")).unwrap();
    assert_eq!(page["pending"], true);
    assert_eq!(page["partial"], true);
    assert_eq!(page["next"], full.len());
    assert!(!page.to_string().contains("detail-only"));
    let entry = &page["rows"][1];
    let mut detail = request("detail");
    detail.offset = entry["at"].as_u64();
    detail.fingerprint = entry["fingerprint"].as_str().map(str::to_owned);
    detail.block = Some(0);
    assert!(
        read_trace(&root, detail).unwrap()["text"]
            .as_str()
            .unwrap()
            .contains("detail-only")
    );
    let mut tail = request("page");
    tail.offset = page["next"].as_u64();
    let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(out, "\"type\":\"user\"}}").unwrap();
    assert_eq!(
        read_trace(&root, tail).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut spoof = request("sources");
    spoof.cwd = "D:/不同项目".into();
    assert_eq!(read_trace(&root, spoof).unwrap()["missing"], true);
    let mut bad = request("page");
    bad.source = Some("../secrets".into());
    assert!(read_trace(&root, bad).is_err());
}
#[test]
fn counts_changed_lines_and_read_bytes_from_tool_evidence() {
    let v = json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t"}]},"toolUseResult":{"structuredPatch":[{"oldLines":19,"newLines":20,"lines":[" context","-old","+new","+more"]}],"file":{"content":"树"}}});
    let b = &project(&v, "main").unwrap()["blocks"][0];
    assert_eq!(
        (
            b["added"].as_u64(),
            b["removed"].as_u64(),
            b["bytes"].as_u64()
        ),
        (Some(2), Some(1), Some(3))
    );
}

#[test]
fn oversized_tail_resumes_after_newline_and_preserves_prefix_digest() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let dir = root.join(crate::codeagent_history::project_slug("D:/项目"));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("s-1.jsonl");
    let header = format!(
        "{}\n",
        json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/项目"})
    );
    for length in [MAX_LINE as usize, MAX_LINE as usize + 32768] {
        let mut contents = header.as_bytes().to_vec();
        contents.resize(contents.len() + length, b'x');
        fs::write(&path, &contents).unwrap();
        let first = read_trace(root, request("page")).unwrap();
        assert_eq!(first["pending"], true);
        assert_eq!(first["next"], header.len());
        assert_eq!(first["fingerprint"], fingerprint(header.as_bytes()));
        contents.push(b'\n');
        let next = contents.len();
        contents.extend_from_slice(b"{\"type\":\"assistant\"}\n");
        fs::write(&path, &contents).unwrap();
        let mut resume = request("page");
        resume.offset = Some(header.len() as u64);
        let page = read_trace(root, resume).unwrap();
        assert_eq!(page["partial"], true);
        assert_eq!(page["pending"], false);
        assert_eq!(page["next"], next);
        assert_eq!(
            page["fingerprint"],
            fingerprint(&contents[header.len()..next])
        );
        let mut after = request("page");
        after.offset = page["next"].as_u64();
        let after = read_trace(root, after).unwrap();
        assert_eq!(after["rows"][0]["at"], next);
        assert_eq!(after["rows"][0]["type"], "assistant");
    }
}

#[test]
fn batch_detail_reads_only_selected_blocks_and_checks_record_identity() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let dir = root.join(crate::codeagent_history::project_slug("D:/项目"));
    fs::create_dir_all(&dir).unwrap();
    let header = format!(
        "{}\n",
        json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/项目"})
    );
    let row = format!(
        "{}\n",
        json!({"type":"assistant","message":{"content":[{"type":"text","text":"甲"},{"type":"thinking","thinking":"暂不展开"},{"type":"text","text":"乙"}]}})
    );
    fs::write(dir.join("s-1.jsonl"), format!("{header}{row}")).unwrap();
    let batch = |hash: String| {
        let mut r = request("detail");
        r.offset = Some(header.len() as u64);
        r.blocks = Some(vec![0, 2]);
        r.fingerprint = Some(hash);
        read_trace(root, r)
    };
    assert!(batch("old".into()).is_err());
    assert_eq!(
        batch(fingerprint(row.as_bytes())).unwrap(),
        json!({"0":{"text":"甲","truncated":false},"2":{"text":"乙","truncated":false}})
    );
}

#[test]
fn native_contract_for_visual_trace() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("projects");
    let dir = root.join(crate::codeagent_history::project_slug("D:/项目"));
    let subs = dir.join("s-1/subagents");
    fs::create_dir_all(&subs).unwrap();
    let main = [
        json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/项目"}),
        json!({"type":"user","isUserPrompt":true,"promptId":"p","uuid":"user","message":{"content":"检查搜索"}}),
        json!({"type":"assistant","parentUuid":"user","uuid":"a","message":{"id":"m","model":"测试模型","content":[{"type":"tool_use","id":"read","name":"Read","input":{"file_path":"src/search.ts"}}]}}),
        json!({"type":"user","promptId":"p","message":{"content":[{"type":"tool_result","tool_use_id":"read","is_error":true,"content":"未找到文件"}]}}),
    ];
    let child = [
        json!({"type":"user","agentId":"one","promptId":"p","message":{"content":"请核对索引"}}),
        json!({"type":"assistant","agentId":"one","uuid":"child","message":{"id":"c","content":[{"type":"text","text":"已核对索引"}]}}),
    ];
    let lines = |rows: &[Value]| rows.iter().map(|v| format!("{v}\n")).collect::<String>();
    fs::write(dir.join("s-1.jsonl"), lines(&main)).unwrap();
    fs::write(subs.join("agent-one.jsonl"), lines(&child)).unwrap();
    fs::write(
        subs.join("agent-one.meta.json"),
        json!({"agentType":"Explore","startTime":1000,"endTime":2000}).to_string(),
    )
    .unwrap();
    let mut manifest = read_trace(&root, request("sources")).unwrap();
    let mut pages = json!({});
    let mut details = json!({});
    for file in manifest["sources"].as_array_mut().unwrap() {
        file["created"] = Value::Null;
        file["modified"] = Value::Null;
        let name = file["name"].as_str().unwrap();
        let mut r = request("page");
        r.source = Some(name.into());
        let page = read_trace(&root, r).unwrap();
        for row in page["rows"].as_array().unwrap() {
            let offset = row["at"].as_u64().unwrap();
            let blocks = row["blocks"].as_array().unwrap();
            for block in std::iter::once(None).chain((0..blocks.len()).map(Some)) {
                let mut r = request("detail");
                r.source = Some(name.into());
                r.offset = Some(offset);
                r.block = block;
                r.fingerprint = row["fingerprint"].as_str().map(str::to_owned);
                let key = format!(
                    "{name}:{offset}:{}",
                    block.map(|i| i.to_string()).unwrap_or_default()
                );
                details[key] = read_trace(&root, r).unwrap();
            }
        }
        pages[name] = page;
    }
    let contract = json!({"manifest":manifest,"pages":pages,"details":details});
    let expected: Value = serde_json::from_str(include_str!(
        "../../../tests/plugins/trace/native-contract.json"
    ))
    .unwrap();
    assert_eq!(contract, expected);
}

#[test]
fn rejects_invalid_metrics_and_foreign_detail() {
    let projected=project(&json!({"type":"query-metrics","ttft_ms":"10","duration_ms":-5,"agent_id":{"unknown":1},"request_seq":3}),"obs").unwrap();
    assert_eq!(projected, json!({"type":"query-metrics","request_seq":3}));
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("projects");
    let dir = root.join(crate::codeagent_history::project_slug("D:/项目"));
    fs::create_dir_all(&dir).unwrap();
    let header = json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/项目"});
    let prefix = format!("{header}\n");
    let foreign = format!(
        "{}\n",
        json!({"type":"assistant","sessionId":"other","message":{"content":"foreign"}})
    );
    let path = dir.join("s-1.jsonl");
    fs::write(&path, format!("{prefix}{foreign}")).unwrap();
    let mut r = request("detail");
    r.offset = Some(prefix.len() as u64);
    r.fingerprint = Some(fingerprint(foreign.as_bytes()));
    assert!(read_trace(&root, r).is_err());
    let page = read_trace(&root, request("page")).unwrap();
    assert_eq!(page["partial"], true);
    assert_eq!(page["rows"].as_array().unwrap().len(), 1);
    fs::write(
        &path,
        format!(
            "{}\n",
            json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/另一个项目"})
        ),
    )
    .unwrap();
    assert!(read_trace(&root, request("sources")).is_err());
}

#[test]
fn page_respects_row_and_byte_limits_and_verifies_the_indexed_prefix() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("projects");
    let dir = root.join(crate::codeagent_history::project_slug("D:/项目"));
    fs::create_dir_all(&dir).unwrap();
    let header = format!(
        "{}\n",
        json!({"type":"system","subtype":"init","sessionId":"s-1","cwd":"D:/项目","version":"old"})
    );
    let ignored = "{\"type\":\"last-prompt\"}\n";
    let message = "{\"type\":\"assistant\"}\n";
    let path = dir.join("s-1.jsonl");
    fs::write(&path, format!("{header}{ignored}{message}")).unwrap();
    let mut one = request("page");
    one.max_rows = Some(1);
    let page = read_trace(&root, one).unwrap();
    assert_eq!(page["next"], header.len());
    assert_eq!(page["rows"].as_array().unwrap().len(), 1);
    let cut = (header.len() + ignored.len()) as u64;
    let mut bounded = request("page");
    bounded.end = Some(cut + 3);
    let page = read_trace(&root, bounded).unwrap();
    assert_eq!(page["next"], cut);
    assert_eq!(page["pending"], true);
    assert_eq!(
        page["fingerprint"],
        fingerprint(format!("{header}{ignored}").as_bytes())
    );
    let verify = || {
        let mut r = request("verify");
        r.ranges = Some(vec![
            TraceRange {
                end: header.len() as u64,
                fingerprint: fingerprint(header.as_bytes()),
            },
            TraceRange {
                end: cut,
                fingerprint: fingerprint(ignored.as_bytes()),
            },
        ]);
        read_trace(&root, r).unwrap()
    };
    assert_eq!(verify(), page["fingerprint"]);
    // Earlier bytes changed, the last indexed line stayed identical, and the file grew.
    fs::write(
        &path,
        format!(
            "{}{ignored}{message}{message}",
            header.replace("old", "new")
        ),
    )
    .unwrap();
    assert_eq!(verify(), Value::Null);
}
