use super::*;

#[test]
fn embedded_editor_accepts_only_desktop_or_loopback_origins() {
    for origin in [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
        "http://localhost:1420",
        "http://127.0.0.1:1420",
    ] {
        assert!(desktop_editor_origin(origin), "{origin}");
    }
    for origin in [
        "null",
        "https://example.org",
        "http://localhost:0",
        "http://localhost:65536",
        "http://localhost:1420/",
        "http://localhost:1420;",
        "http://tauri.localhost@other.test",
        "http://localhost:1420\r\nX-Test: allowed",
    ] {
        assert!(!desktop_editor_origin(origin), "{origin}");
    }
}

#[test]
fn embedded_editor_binds_a_loopback_port_the_browser_can_open() -> Result<()> {
    assert!(!editor_port_is_allowed(1720));
    assert!(!editor_port_is_allowed(6667));
    assert!(editor_port_is_allowed(49152));
    let server = bind_editor_server()?;
    let address = server.server_addr().to_ip().context("缺少本机地址")?;
    assert!(address.ip().is_loopback());
    assert!(editor_port_is_allowed(address.port()));
    Ok(())
}

#[test]
fn browser_and_cli_cannot_write_documents_themselves() {
    let ui = include_str!("editor.html");
    assert!(ui.contains("fetch("));
    assert!(!ui.contains("showSaveFilePicker") && !ui.contains("createWritable("));
    let main = include_str!("main.rs");
    let cli = main.split("fn client(").nth(1).unwrap();
    assert!(!cli.contains("Draft::save") && !cli.contains("document::render"));
    let manifest = include_str!("../Cargo.toml");
    for runtime in ["univer", "pptist", "libreoffice", "exchange-node", "cfb ="] {
        assert!(!manifest.to_lowercase().contains(runtime))
    }
    check_format_modules(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
}

#[test]
fn desktop_presentation_routes_share_the_agent_persistence_transaction() {
    let service = include_str!("main.rs")
        .split("fn serve(")
        .nth(1)
        .unwrap()
        .split("fn command_reads_draft(")
        .next()
        .unwrap();
    let writes = service
        .split("req.method() == &Method::Post")
        .skip_while(|arm| !arm.contains("path.starts_with(\"/media/insert/\")"))
        .filter_map(|arm| {
            let (_, handler) = arm.split_once("let result = ")?;
            // 普通响应与直接序列化的文稿响应都必须先走同一写入事务。
            let end = handler.find("reply(result)?")
                .or_else(|| handler.find("match result {"))?;
            Some(&handler[..end])
        })
        .collect::<Vec<_>>();
    assert!(writes.len() >= 8);
    assert!(writes.iter().any(|handler| handler.contains("dispatch_with_state(draft, v, human, state_metadata)")));
    let storage = include_str!("draft.rs");
    let checkpoint = storage.split_once("pub fn checkpoint(").unwrap().1;
    let (_, buffered) = checkpoint.split_once("serde_json::to_writer(&mut writer, &data)?").unwrap();
    let (_, flushed) = buffered.split_once("writer.flush()?").unwrap();
    let (_, synced) = flushed.split_once("tmp.as_file().sync_all()?;").unwrap();
    let (between, _) = synced.split_once("tmp.persist(path)?;").unwrap();
    // Only the timing sample may sit between durable sync and atomic replacement.
    assert_eq!(between.trim(), "let synced = elapsed();");
    assert!(
        writes
            .iter()
            .all(|write| write.contains("apply_draft_write")),
        "all draft command and binary upload handlers must use the same persistence boundary"
    );
    assert!(!service.contains(".checkpoint(&checkpoint)"));
}

#[test]
fn only_static_editor_can_load_before_recovery() {
    let service = include_str!("main.rs").split_once("fn serve(").unwrap().1;
    let (shell, after_recovery) = service.split_once("worker.join()").unwrap();
    assert!(shell.contains(".try_lock()"));
    let load = shell.split_once("let load = move ||").unwrap().1;
    assert!(load.contains("Draft::open(&target)?"));
    assert!(load.contains("draft.path == target"));
    assert!(load.contains(".spawn(load)?"));
    assert!(shell.contains("conflicts.recover_on_open(&mut draft)?"));
    assert!(shell.contains("editor_page(read_only"));
    assert!(!shell.contains("apply_draft_write("));
    assert!(!shell.contains("dispatch("));
    let (guard, _) = after_recovery.split_once("editing.retain_live_turns").unwrap();
    assert!(guard.contains("草稿恢复失败"));
    assert!(guard.contains("continue;"));
}

#[test]
fn conflicting_drafts_are_reviewed_locally_and_cleanup_requires_manual_save() {
    let service = include_str!("main.rs");
    let editor = include_str!("editor.html");
    let recovery = include_str!("draft/recovery.rs");
    assert!(service.contains("conflicts.recover_on_open(&mut draft)?"));
    assert!(service.contains("仅用户可以查看和恢复旧草稿"));
    assert!(service.split_whitespace().collect::<Vec<_>>().join(" ").contains(
        "if human { if !read_only && op == \"save\" { if conflicts.clear_after_save()"
    ));
    assert_eq!(service.matches("conflicts.clear_after_save()").count(), 1);
    assert!(recovery.contains("recovered.save_copy("));
    assert!(recovery.contains("fingerprint(&bytes) == *hash"));
    assert!(editor.contains("手动保存成功后会清理此文稿的旧草稿"));
    assert!(editor.contains("requestDesktop(\"save-copy-path\", {}, \"无法选择副本路径\""));
}

#[test]
fn editing_rights_require_clean_handoff_and_expire_with_the_turn() -> Result<()> {
    let mut editing = DraftEditing::default();
    editing.register_editor("first-editor");
    editing.register_editor("second-editor");
    assert!(editing.authorize(true, false, "first-turn", true).is_err());
    assert!(editing.handoff.is_none());
    assert!(
        editing
            .authorize(true, false, "first-turn", false)
            .unwrap_err()
            .is::<EditHandoffPending>()
    );
    let id = editing.handoff.as_ref().unwrap().id.clone();
    editing.finish_handoff("first-editor", Some(&id), true);
    assert!(editing.awaiting_agent("first-editor"));
    assert!(editing.authorize(true, false, "other-turn", false).is_err());
    editing.finish_handoff("second-editor", Some(&id), false);
    assert!(editing.authorize(true, false, "first-turn", false).is_err());
    assert!(editing.authorize(true, true, "human", false).is_ok());
    assert!(
        editing
            .authorize(true, false, "other-turn", false)
            .unwrap_err()
            .is::<EditHandoffPending>()
    );
    let id = editing.handoff.as_ref().unwrap().id.clone();
    editing.finish_handoff("first-editor", Some(&id), true);
    editing.finish_handoff("second-editor", Some(&id), true);
    editing.authorize(true, false, "other-turn", false)?;
    assert!(editing.authorize(true, false, "third-turn", false).is_err());
    assert!(editing.authorize(true, true, "human", false).is_err());
    editing.retain_live_turns(&|turn| turn != "other-turn");
    editing.authorize(true, true, "human", false)?;
    assert!(command_reads_draft(&json!({"op":"query"})));
    assert!(!command_reads_draft(&json!({"op":"undo"})));
    Ok(())
}

#[test]
fn agent_commit_persists_atomically_without_entering_human_undo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("session.pptx");
    let checkpoint = temp.path().join("checkpoint.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let initial = fs::read(&file)?;
    let rename = |draft: &mut Draft, name: &str, human: bool| {
        let slide = &draft.deck.slides[0];
        let id = slide.id.clone();
        let version = slide.name_version;
        dispatch(
            draft,
            json!({"op":"renameSlide","slide":id,"name":name,"version":version}),
            human,
        )
    };

    apply_draft_write(&mut draft, false, &checkpoint, |draft| {
        rename(draft, "人工", true)
    })?;
    assert!(draft.has_unsaved_human_edits());
    assert_eq!(fs::read(&file)?, initial);
    draft.discard(&checkpoint)?;
    assert!(!draft.has_unsaved_human_edits());
    assert_eq!(fs::read(&file)?, initial);

    let result = apply_draft_write(&mut draft, true, &checkpoint, |draft| {
        rename(draft, "Agent", false)
    })?;
    assert_ne!(fs::read(&file)?, initial);
    assert_eq!(Draft::open(&file)?.deck.slides[0].name, "Agent");
    assert_eq!(result["dirty"], false);
    assert!(draft.human_undo_history().next().is_none());
    assert!(!checkpoint.exists());
    let applied = draft.history.last().unwrap().id;
    assert!(draft.undo(applied, false).is_err());

    fs::write(&file, b"changed by another app")?;
    let error = apply_draft_write(&mut draft, true, &checkpoint, |draft| {
        rename(draft, "失败", false)
    })
    .unwrap_err();
    assert!(format!("{error:#}").contains("原件已被其他程序修改"));
    assert_eq!(fs::read(&file)?, b"changed by another app");
    assert_eq!(draft.deck.slides[0].name, "Agent");
    assert!(!draft.dirty());
    Ok(())
}

#[test]
fn chart_number_formatter_is_embedded_and_has_no_external_runtime() {
    let source = include_str!("../vendor/ssf-0.11.3/ssf.js");
    let license = include_str!("../vendor/ssf-0.11.3/LICENSE");
    assert!(source.contains("SSF.version = '0.11.3'") && license.contains("Apache License"));
    for call in [
        "fetch(",
        "XMLHttpRequest",
        "WebSocket",
        "eval(",
        "new Function",
        "require(",
        "</script",
    ] {
        assert!(!source.contains(call), "内置数字格式化器包含 {call}");
    }
    assert!(include_str!("editor.html").contains("/* AAW_EMBED_SSF */"));
    assert!(include_str!("main.rs").contains("include_str!(\"../vendor/ssf-0.11.3/ssf.js\")"));
}
#[test]
fn background_patterns_share_a_complete_embedded_catalog() {
    let data = document::PATTERN_PRESETS;
    assert!(!data.contains("</script"));
    let catalog: Vec<Value> = serde_json::from_str(data).unwrap();
    assert_eq!(catalog.len(), 54);
    let mut presets = std::collections::BTreeSet::new();
    for entry in catalog {
        let preset = entry["preset"].as_str().unwrap();
        assert!(presets.insert(preset.to_owned()));
        assert!(!entry["label"].as_str().unwrap().is_empty());
        let rows = entry["mask"].as_array().unwrap();
        assert!((1..=8).contains(&rows.len()));
        let width = rows[0].as_str().unwrap().len();
        assert!((1..=8).contains(&width));
        for row in rows {
            let row = row.as_str().unwrap();
            assert_eq!(row.len(), width);
            assert!(row.bytes().all(|symbol| b".+*#".contains(&symbol)));
        }
    }
    assert!(include_str!("editor.html").contains("/* AAW_EMBED_PATTERNS */"));
    assert!(include_str!("main.rs").contains("document::PATTERN_PRESETS"));
}

#[test]
fn native_shape_catalog_resolves_in_model_and_embedded_canvas() {
    assert!(!preset_shapes::DATA.contains("</script"));
    assert_eq!(preset_shapes::PRESETS.len(), 65);
    assert!(include_str!("editor.html").contains("/* AAW_EMBED_SHAPE_PRESETS */"));
    assert!(include_str!("main.rs").contains("preset_shapes::DATA"));
    for (name, preset) in preset_shapes::PRESETS.iter() {
        let kind = document::GeometryKind::closed_preset(name).expect("预设可打开和保存");
        assert_eq!(kind.has_text_region(), preset.text.is_some(), "{name}");
        let defaults = kind.default_guides();
        assert_eq!(
            defaults.as_ref().map_or(0, Vec::len),
            preset.adjustments.len()
        );
        for (i, (guide, ..)) in preset.adjustments.iter().enumerate() {
            assert_eq!(kind.guide_name(i), Some(guide.as_str()));
        }
        for (w, h) in [(240., 240.), (460., 120.), (120., 460.)] {
            let ports = preset.ports(w, h, defaults.as_deref());
            assert!(
                ports.iter().flatten().all(|point| point.is_finite()),
                "{name}"
            );
        }
    }
}

fn check_format_modules(dir: &std::path::Path) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let p = entry.unwrap().path();
        if p.is_dir() {
            check_format_modules(&p);
            continue;
        }
        if p.extension().and_then(|s| s.to_str()) != Some("rs") {
            continue;
        }
        let name = p.file_name().unwrap().to_str().unwrap();
        // 草稿恢复模块只管理冲突检查点和备份，文稿导出仍调用 Draft::save_copy。
        if matches!(name, "main.rs" | "draft.rs")
            || p.ends_with("draft/recovery.rs")
            || name.ends_with("tests.rs")
        {
            continue;
        }
        let body = std::fs::read_to_string(&p).unwrap();
        for io in [
            "std::fs",
            "fs::File",
            "OpenOptions",
            "fs::write",
            "tempfile::tempfile",
            "Command::new",
            "TcpStream",
            "reqwest::",
        ] {
            assert!(
                !body.contains(io),
                "{} 中的 {} 绕开草稿或引入外部运行时",
                p.display(),
                io
            );
        }
    }
}
#[test]
fn damaged_input_returns_an_error() {
    for bytes in [b"".as_slice(), b"PK\x03\x04data", &[0xd0, 0xcf, 0x11, 0xe0]] {
        assert!(document::read(bytes).is_err())
    }
}

#[test]
fn draft_opens_only_pptx_packages() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("演示.ppt");
    let valid = pptx::blank_deck()?;
    fs::write(&path, &valid)?;
    assert!(Draft::open(&path).is_err());
    assert_eq!(fs::read(&path)?, valid);

    let path = path.with_extension("pptx");
    let legacy = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    fs::write(&path, legacy)?;
    assert!(Draft::open(&path).is_err());
    assert_eq!(fs::read(&path)?, legacy);

    fs::write(&path, valid)?;
    assert_eq!(Draft::open(&path)?.deck.slides.len(), 1);
    Ok(())
}

#[test]
fn compatibility_diagnostics_do_not_gate_all_desktop_or_cli_edits() {
    let storage = include_str!("draft.rs");
    let editor = include_str!("editor.html");
    let service = include_str!("main.rs");
    assert!(storage.contains("require_preserved_imports(Some(id))?"));
    assert!(storage.contains("verify_imported_content(&self.source, bytes"));
    assert!(service.contains("dispatch(draft, v, human)"));
    assert!(!storage.contains("warnings.is_empty()"));
    assert!(!include_str!("draft/text_flow.rs").contains("warnings.is_empty()"));
    assert!(!include_str!("home-ribbon.js").contains("warnings.length"));
    for line in editor.lines().filter(|line| line.contains(".warnings.length")) {
        assert!(!line.contains("disabled") && !line.contains("return;"), "{line}");
    }
}

#[test]
fn editor_disclosure_markers_share_one_global_size_rule() {
    let html = include_str!("editor.html");
    let css = html
        .split_once("<style>")
        .unwrap()
        .1
        .split_once("</style>")
        .unwrap()
        .0;
    let marker_rules =
        regex::Regex::new(r"(?m)([^{}]*::(?:marker|-webkit-details-marker)[^{}]*)\{([^{}]*)\}")
            .unwrap();
    let selectors = marker_rules
        .captures_iter(css)
        .map(|rule| (rule[1].trim().to_owned(), rule[2].trim().to_owned()))
        .filter(|(selector, _)| {
            selector.contains("summary") || selector.contains("-webkit-details-marker")
        })
        .collect::<Vec<_>>();
    assert_eq!(
        selectors,
        [(
            "details > summary::marker".into(),
            r#"content: "";"#.into()
        )]
    );
}

#[test]
fn slide_object_failures_stay_inside_the_import_boundary() {
    let reader = include_str!("pptx.rs").split_once("for (layer, sp) in objects.into_iter().enumerate()").unwrap().1;
    let (inside, after) = reader.split_once("if let Err(error) = imported").unwrap();
    let (before, body) = inside.split_once("let imported = (|| -> Result<()>").unwrap();
    assert!(!before.contains('?'));
    for entry in ["table::read(", "picture::read(", "chart::read_frame(", "geometry::read("] {
        assert!(body.contains(entry), "{entry}");
    }
    let handler = after.split_once("other_placeholder_indices.retain").unwrap().0;
    assert!(handler.contains("warn(") && handler.contains("unavailable_object("));
    assert!(!handler.contains('?'));
    assert!(include_str!("editor.html").contains("slide.unavailable"));
}
