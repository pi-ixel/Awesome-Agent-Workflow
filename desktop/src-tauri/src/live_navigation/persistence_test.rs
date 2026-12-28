// Separate processes exercise actual Desktop binding, search catalog, hosted providers
// and the shutdown hook. Only the two memory controls opt out of durable facts.
use super::*;

mod rust_drafts;

// 已登记的查询在等待缓存锁时，模拟 FilePreview 重绑发出的普通导航取消。
fn while_rebinding(scope: &Scope, input: Value, cancel_editor: bool) -> Result<Value> {
    std::thread::scope(|threads| {
        let cache = scope.cache.lock().unwrap();
        let seq = scope.request.load(Ordering::Acquire);
        let work = threads.spawn(move || {
            if input["op"] == "editorConfirm" {
                scope.confirm(seq, &input)
            } else {
                scope.editor_query(seq, input, &Windows::default())
            }
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        let token = loop {
            if let Some(token) = scope.editor_requests.lock().unwrap().get("query").cloned() {
                break token;
            }
            assert!(!work.is_finished() && Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(1));
        };
        scope.cancel();
        assert_ne!(scope.request.load(Ordering::Acquire), seq);
        assert!(!token.cancelled());
        if cancel_editor {
            scope.cancel_editor("query").unwrap();
            assert!(token.cancelled());
        }
        drop(cache);
        let result = work.join().unwrap();
        assert!(scope.editor_requests.lock().unwrap().is_empty());
        result
    })
}

#[test]
fn navigation_native_restart() {
    let Some(id) = std::env::var_os("AAW_NAV_TEST_NONCE") else {
        let id = uuid::Uuid::new_v4().to_string();
        let fixture = tempfile::tempdir().unwrap();
        for phase in [
            "mapper_index",
            "background",
            "memory",
            "drafts",
            "rust_drafts",
            "cold",
            "warm",
            "edit",
            "revoke",
            "after",
            "clear",
            "markers",
            "type_definition",
            "editor_partial",
            "symbol_pages",
            "thresholds",
            "oversize",
            "manifest_warm",
            "maven",
            "web_model",
            "definition",
        ] {
            let ok = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "live_navigation::persistence_test::navigation_native_restart",
                    "--nocapture",
                ])
                .env("AAW_NAV_TEST_NONCE", &id)
                .env("AAW_NAV_TEST_PARENT", fixture.path())
                .env("AAW_NAV_TEST_PHASE", phase)
                .status()
                .unwrap();
            assert!(ok.success(), "{phase}");
        }
        return;
    };
    let nonce = uuid::Uuid::parse_str(id.to_str().unwrap()).unwrap();
    let phase = std::env::var("AAW_NAV_TEST_PHASE").unwrap();
    settings::set_mask(15);
    if phase == "rust_drafts" {
        return rust_drafts::run();
    }
    if phase == "thresholds" {
        return admission_boundaries();
    }
    if phase == "definition" {
        return definition_test::run();
    }
    if phase == "web_model" {
        return web_model_test::run();
    }
    if phase == "maven" {
        return maven_test::run();
    }
    let base = PathBuf::from(std::env::var_os("AAW_NAV_TEST_PARENT").unwrap())
        .join(format!("aaw-check-{nonce}-{}", match phase.as_str() {
            "mapper_index" => "mapper", "background" => "true", _ => "false",
        }));
    let root = base.join("root");
    let data = base.join("host");
    // StorageLocation migrates workspace records, never the private native index.
    let local = base.join("local");
    assert!(!data.join("navigation-v1").exists());
    let project = display_path(&root);
    if matches!(phase.as_str(), "mapper_index" | "memory" | "background") {
        std::fs::create_dir(&base).unwrap();
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&data).unwrap();
        std::fs::create_dir(&local).unwrap();
        let workspace =
            json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
        crate::storage_preferences::write_record(
            &data.join("configuration/preferences.json"),
            &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
        )
        .unwrap();
        std::fs::write(root.join("Item.java"), "class Item { void work(){} }").unwrap();
        std::fs::write(root.join("item.ts"), "export class Item {}").unwrap();
    }
    if phase == "edit" {
        std::fs::write(root.join("item.ts"), "export class Updated {}").unwrap()
    }
    if phase == "symbol_pages" {
        let source = (0..321)
            .map(|i| format!("class Needle{i:03} {{}}\n"))
            .collect::<String>();
        std::fs::write(root.join("Needle.java"), source).unwrap();
    }
    if phase == "oversize" {
        // Exercise admission by count and bytes, and keep the only method
        // implementation beyond the former per-file boundary.
        let filler = " ".repeat(1024);
        for i in 0..4001 {
            std::fs::write(root.join(format!("aa{i:04}.ts")), &filler).unwrap();
        }
        std::fs::write(root.join("Api.java"), "interface Api { void run(); }").unwrap();
        std::fs::write(
            root.join("zzImpl.java"),
            format!(
                "{}\nclass Impl implements Api {{ public void run() {{}} }}",
                " ".repeat(2_000_001)
            ),
        )
        .unwrap();
    }
    if phase == "editor_partial" {
        std::fs::write(root.join("Unreadable.java"), [0xff, 0xfe, 0xff]).unwrap();
    }
    if phase == "type_definition" || phase == "editor_partial" {
        std::fs::write(
            root.join("Api.java"),
            "interface Api { void run(Long id); }",
        )
        .unwrap();
        std::fs::write(
            root.join("Caller.java"),
            "class Caller { Api api; void go(Long id){ api.run(id); } }",
        )
        .unwrap();
    }
    if phase == "markers" {
        std::fs::write(
            root.join("client.js"),
            "export function list() { return request({ url: '/demo/list', method: 'get' }) }",
        )
        .unwrap();
        for i in 0..67 {
            std::fs::write(
                root.join(format!("other{i}.js")),
                "export const example = 42",
            )
            .unwrap();
        }
    }
    if matches!(phase.as_str(), "memory" | "drafts") {
        lifecycle::policy(&data, None, false);
    } else {
        lifecycle::set_profile(&data, &local);
        assert_eq!(lifecycle::profile_local(&data), Some(local.as_path()));
        assert!(lifecycle::profile_local(&root).is_none());
    }
    // 无需会话身份文件。登记项目也不能越权访问其他根目录或未配置的关联目录。
    let input = json!({"project":project,"root":project,"related":[]});
    if phase == "memory" {
        let other = display_path(&data);
        assert!(bind(data.clone(), json!({"project":other,"root":other})).is_err());
        assert!(bind(data.clone(), json!({"project":project,"root":other})).is_err());
        assert!(
            bind(
                data.clone(),
                json!({"project":project,"root":project,"related":[other]})
            )
            .is_err()
        );
    }
    let binding = bind(data.clone(), input.clone()).unwrap();
    let scope = active().unwrap();
    if phase == "mapper_index" {
        let folder = root.join("src/main/resources/mapper/demo");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(root.join("Item.java"),
            "package demo; public interface Item { String work(); }").unwrap();
        std::fs::write(folder.join("Item.xml"),
            r#"<mapper namespace="demo.Item"><select id="work">SELECT 1</select></mapper>"#).unwrap();
        std::fs::write(root.join("src/main/resources/Other.xml"), "<project/>").unwrap();
        std::fs::write(root.join("pom.xml"), "<project/>").unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut page = indexing::dispatch(&scope, "indexStart", None).unwrap();
        while matches!(page["phase"].as_str(), Some("scanning" | "indexing" | "invalidated")) {
            assert!(Instant::now() < deadline, "{page}");
            if page["phase"] == "invalidated" {
                eprintln!("MAPPER_RECALIBRATE {page}");
                std::thread::sleep(Duration::from_millis(750));
                page = indexing::dispatch(&scope, "indexStart", None).unwrap();
            } else {
                std::thread::sleep(Duration::from_millis(10));
                page = indexing::dispatch(&scope, "indexStatus", None).unwrap();
            }
        }
        let manual = scope.query(scope.cancel(), json!({"op":"rebuild"}), &Windows::default(), None).unwrap();
        eprintln!("MAPPER_INDEX auto={page} manual={manual}");
        assert_eq!(page["mapperCandidates"], 1, "{page}");
        assert_eq!(page["phase"], "ready", "{page}");
        assert_eq!(page["planned"], 3, "{page}");
        assert_eq!(page["indexed"], 3, "{page}");
        assert_eq!(manual["indexed"], page["indexed"], "{manual}");
        assert_eq!(manual["persistent"], true, "{manual}");
        assert_eq!(manual["complete"], true, "persisted Mapper XML: {manual}");
        // Rebuilding drops the bound catalog. Re-enter through the public command.
        let large = scope.query(scope.cancel(), json!({"op":"rebuild"}), &Windows::default(), None).unwrap();
        eprintln!("MAPPER_REPEAT {large}");
        assert_eq!(large["complete"], true, "{large}");
        assert_eq!(large["indexed"], 3, "{large}");
        return;
    }
    if phase == "background" {
        let stale_catalog = scope.index();
        let until = Instant::now() + Duration::from_secs(15);
        while stale_catalog.sources().unwrap().is_none() {
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(10));
        }
        for n in 0..65 {
            std::fs::write(root.join(format!("Only{n}.java")), format!("class Only{n} {{}}")).unwrap();
        }
        let run = |op| indexing::dispatch(&scope, op, None);
        settings::set_mask(0);
        assert!(run("indexStart").is_err());
        assert!(!data.join("navigation-v1").exists());
        settings::set_mask(15);
        let first = scope.indexing.foreground();
        let second = scope.indexing.foreground();
        drop(first);
        run("indexStart").unwrap();
        // A foreground query must keep its proof even if a stale listing
        // already exists. Calibration will replace it after the last reader.
        let busy_epoch = scope.epoch.load(Ordering::Acquire);
        for _ in 0..8 {
            std::thread::sleep(Duration::from_millis(10));
            let status = run("indexStatus").unwrap();
            assert_eq!(status["phase"], "scanning");
            assert_eq!(status["indexed"], 0);
            assert_eq!(scope.epoch.load(Ordering::Acquire), busy_epoch);
        }
        assert_eq!(run("indexCancel").unwrap()["phase"], "cancelled");
        drop(second);
        // No file panel, definition, rebuild or chat session involved.
        let mut page = run("indexStart").unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut last = 0;
        while matches!(page["phase"].as_str(), Some("scanning" | "indexing")) {
            assert!(Instant::now() < deadline, "{page}");
            let indexed = page["indexed"].as_u64().unwrap();
            assert!(indexed >= last);
            last = indexed;
            std::thread::sleep(Duration::from_millis(10));
            page = run("indexStatus").unwrap();
        }
        assert_eq!(page["phase"], "ready", "{page}");
        assert_eq!(page["planned"], 67);
        assert_eq!(page["indexed"], 67);
        let home = local.join("navigation-v1");
        let database = std::fs::read_dir(home).unwrap()
            .map(|entry| entry.unwrap().path().join("index-v1.sqlite"))
            .find(|p| p.is_file()).unwrap();
        let bytes = database.metadata().unwrap().len();
        assert!(bytes > 0);
        assert_eq!(page["databaseBytes"].as_u64(), Some(bytes));
        let saved_path = root.join("Only0.java");
        let saved = std::fs::read(&saved_path).unwrap();
        let document = display_path(&Path::new(binding["root"].as_str().unwrap()).join("Only0.java"));
        let query = |seq, input| scope.query(seq, input, &Windows::default(), None);
        let symbols = |ticket, needle: &str| {
            let mut hit = query(ticket, json!({"op":"symbolsFirst","query":needle})).unwrap();
            if hit["continuation"].is_number() {
                hit = query(ticket, json!({"op":"symbolsRest","query":needle,
                    "epoch":hit["epoch"],"continuation":ticket})).unwrap();
            }
            hit
        };
        let listing = scope.catalog.lock().unwrap().clone();
        for revision in 1..=3 {
            let before = scope.epoch.load(Ordering::Acquire);
            let ticket = scope.cancel();
            let hit = symbols(ticket, "Only64");
            assert_eq!(hit["items"][0]["name"], "Only64", "{hit}");
            assert!(listing.ptr_eq(&scope.catalog.lock().unwrap()), "ready queries must reuse the covered directory listing");
            let proof = json!({"op":"confirm","path":hit["items"][0]["path"],"epoch":hit["epoch"]});
            assert_eq!(scope.confirm(ticket, &proof).unwrap(), true);
            let index_bytes = std::fs::read(&database).unwrap();
            let change = if revision == 3 {
                json!({"revision":revision,"alive":[],"changes":[]})
            } else {
                json!({"revision":revision,"alive":["doc"],"changes":[{
                    "docId":"doc","path":document,"bufferVersion":revision,
                    "text":format!("class DraftOnly{revision} {{}}")
                }]})
            };
            scope.synchronize(change).unwrap();
            assert!(scope.epoch.load(Ordering::Acquire) > before);
            assert!(scope.confirm(ticket, &proof).is_err());
            assert_eq!(run("indexStatus").unwrap(), page, "draft must not restart a covered disk index");
            assert_eq!(std::fs::read(&saved_path).unwrap(), saved);
            assert_eq!(std::fs::read(&database).unwrap(), index_bytes);
            let needle = if revision == 3 { "Only0".to_owned() } else { format!("DraftOnly{revision}") };
            let hits = symbols(scope.cancel(), &needle);
            assert!(hits["items"].as_array().unwrap().iter().any(|row|
                row["path"] == document && row["name"] == needle && row["draft"] == (revision != 3)
            ), "{hits}");
        }
        let closed = symbols(scope.cancel(), "DraftOnly2");
        assert_eq!(closed["total"], 0, "{closed}");
        let result = scope.query(scope.cancel(), json!({"op":"rebuild"}), &Windows::default(), None).unwrap();
        assert_eq!(result["indexed"], 67);
        assert_eq!(scope.cache.lock().unwrap().domain.as_ref().unwrap().0.parses(), [0; 3]);
        scope.synchronize(json!({"revision":4,"alive":["doc"],"changes":[{
            "docId":"doc","path":document,"bufferVersion":4,"text":"class Unsaved {}"
        }]})).unwrap();
        assert_eq!(run("indexStatus").unwrap(), page);
        watch_start(&scope.root, 73);
        let before = scope.epoch.load(Ordering::Acquire);
        watch_end(Some(74));
        assert_eq!(scope.epoch.load(Ordering::Acquire), before);
        watch_end(Some(73));
        assert!(scope.draft_matches(&scope.root, "Only0.java", &json!({
            "docId":"doc","bufferVersion":4,"text":"class Unsaved {}"
        })).unwrap());
        assert!(scope.epoch.load(Ordering::Acquire) > before, "lost watcher must revoke the ready revision");
        assert_eq!(run("indexStatus").unwrap()["phase"], "invalidated");
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::{ERROR_NOTIFY_ENUM_DIR, ERROR_SUCCESS};
            #[derive(Debug, Copy, Clone)]
            enum Failure { Overflow(u32), Pending, Text(&'static str), Rewrite }
            use Failure::*;
            for failure in [Overflow(ERROR_SUCCESS), Overflow(ERROR_NOTIFY_ENUM_DIR), Pending,
                Text("text"), Text("textPage"), Text("textConfirm"), Rewrite] {
                let mut status = run("indexStart").unwrap();
                let deadline = Instant::now() + Duration::from_secs(15);
                while matches!(status["phase"].as_str(), Some("scanning" | "indexing")) {
                    assert!(Instant::now() < deadline, "{status}");
                    std::thread::sleep(Duration::from_millis(10));
                    status = run("indexStatus").unwrap();
                }
                assert_eq!(status["phase"], "ready", "{status}");
                let old = scope.epoch.load(Ordering::Acquire);
                match failure {
                    Pending => {
                        indexing::coverage::mark_lost(&scope);
                        assert!(scope.query(scope.cancel(), json!({"op":"symbolsFirst","query":"Only64"}),
                            &Windows::default(), None).is_err(), "pending loss must reject first lookup without status poll");
                    }
                    Text(op) => {
                        let seq = scope.cancel();
                        let run_text = |input| scope.text_query(seq, input, &Windows::default());
                        let first = json!({"id":"search","op":"text","query":"Only64"});
                        let mut hit = run_text(first.clone()).unwrap();
                        while hit["items"].as_array().unwrap().is_empty() {
                            assert!(hit["done"] != true && Instant::now() < deadline, "{hit}");
                            hit = run_text(json!({"id":"search","op":"textPage"})).unwrap();
                        }
                        let proof = json!({"id":"search","op":"textConfirm","row":hit["items"][0]});
                        assert_eq!(run_text(proof.clone()).unwrap(), true);
                        indexing::coverage::mark_lost(&scope);
                        let request = match op {
                            "text" => first,
                            "textConfirm" => proof,
                            _ => json!({"id":"search","op":"textPage","offset":0}),
                        };
                        assert!(run_text(request).is_err(), "lost coverage cannot validate {op}");
                        assert!(run_text(json!({"id":"search","op":"textClose"})).is_ok());
                    }
                    Overflow(error) => indexing::coverage::inject(&scope, error, 0),
                    Rewrite => std::fs::write(root.join("Only0.java"), "class OnlyX {}").unwrap(),
                }
                while run("indexStatus").unwrap()["phase"] != "invalidated" {
                    assert!(Instant::now() < deadline, "lost change {failure:?}");
                    std::thread::sleep(Duration::from_millis(10));
                }
                assert!(scope.epoch.load(Ordering::Acquire) > old);
                assert!(scope.draft_matches(&scope.root, "Only0.java", &json!({
                    "docId":"doc","bufferVersion":4,"text":"class Unsaved {}"
                })).unwrap());
            }
        }
        let busy = scope.cache.lock().unwrap();
        run("indexStart").unwrap();
        scope.invalidate();
        assert_eq!(run("indexStatus").unwrap()["phase"], "invalidated");
        assert_eq!(run("indexCancel").unwrap()["phase"], "cancelled");
        scope.invalidate();
        assert_eq!(run("indexStatus").unwrap()["phase"], "cancelled");
        drop(busy);
        return;
    }
    if phase == "cold" {
        let home = local.join("navigation-v1");
        assert!(!home.exists(), "binding alone must not open an index");
        settings::set_mask(0);
        assert!(scope.query(scope.cancel(), json!({"op":"rebuild"}), &Windows::default(), None).is_err());
        assert!(scope.cache.lock().unwrap()._catalog.is_none());
        assert!(!home.exists());
        settings::set_mask(15);
        std::fs::write(&home, b"not an index").unwrap();
        let error = scope
            .query(scope.cancel(), json!({"op":"rebuild"}), &Windows::default(), None)
            .unwrap_err();
        assert!(error.contains("本地索引"), "{error}");
        assert_eq!(std::fs::read(&home).unwrap(), b"not an index");
        assert!(scope.cache.lock().unwrap().domain.is_none());
        std::fs::remove_file(home).unwrap();
        scope.invalidate();
    }
    if phase == "symbol_pages" {
        let search = |seq, input| scope.query(seq, input, &Windows::default(), None);
        let seq = scope.cancel();
        let first = search(seq, json!({"op":"symbolsFirst","query":"Needle"})).unwrap();
        let page = if first["continuation"].is_number() {
            search(seq,json!({"op":"symbolsRest","query":"Needle","epoch":first["epoch"],"continuation":seq})).unwrap()
        } else {
            first
        };
        assert_eq!(page["total"], 321);
        let next = |offset| {
            search(
                seq,
                json!({"op":"symbolsPage","query":"Needle","offset":offset,"epoch":page["epoch"],"ticket":seq}),
            )
        };
        assert!(next(300).is_err());
        let middle = next(150).unwrap();
        let last = next(300).unwrap();
        assert_eq!(last["items"].as_array().unwrap().len(), 21);
        let names = [&page, &middle, &last]
            .into_iter()
            .flat_map(|p| p["items"].as_array().unwrap())
            .map(|r| r["name"].as_str().unwrap())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(names.len(), 321);
        scope.invalidate();
        assert!(next(150).is_err());
        drop(scope);
        shutdown();
        assert!(released());
        return;
    }
    if phase == "type_definition" || phase == "editor_partial" {
        let folder = Path::new(binding["root"].as_str().unwrap());
        let api = display_path(&folder.join("Api.java"));
        let path = display_path(&folder.join("Caller.java"));
        let source = std::fs::read_to_string(&path).unwrap();
        let pos = |s: &str| hyper_lsp_core::position(&source, source.find(s).unwrap()).unwrap();
        let run = |q| {
            scope.editor_query(
                scope.request.load(Ordering::Acquire),
                q,
                &Windows::default(),
            )
        };
        let old_seq = scope.request.load(Ordering::Acquire);
        scope.cancel();
        let caps = scope
            .editor_query(
                old_seq,
                json!({"op":"editorCapabilities","path":path}),
                &Windows::default(),
            )
            .unwrap();
        assert_eq!(caps["protocol"], "editor.v1");
        assert!(
            caps["operations"]
                .as_array()
                .unwrap()
                .iter()
                .any(|op| op == "codeActions")
        );
        let query = |action: Value| {
            json!({"op":"editor","path":path,"request":{
                "path":path,"requestId":"query","docId":"caller","bufferVersion":1,"text":source,"action":action
            }})
        };
        let signature =
            || run(query(json!({"op":"signatureHelp","position":pos("id);")}))).unwrap();
        let diagnostics = || run(query(json!({"op":"diagnostics","scope":"file"}))).unwrap();
        if phase == "editor_partial" {
            let answer = signature();
            assert_eq!(answer["items"][0]["signatures"][0], "run(Long)", "{answer}");
            for page in [answer, diagnostics()] {
                assert_eq!(page["complete"], false, "{page}");
                assert!(
                    page["reason"]
                        .as_str()
                        .is_some_and(|s| s.contains("工作区文件未能全部读取")),
                    "{page}"
                );
            }
            drop(scope);
            shutdown();
            assert!(released());
            std::fs::write(root.join("Unreadable.java"), "class Readable {}").unwrap();
            return;
        }
        let ask = || query(json!({"op":"signatureHelp","position":pos("id);")}));
        let mut mismatched = ask();
        mismatched["request"]["path"] = json!(api);
        assert!(run(mismatched).is_err());
        let mut outside = ask();
        let outside_file = data.join("Caller.java");
        std::fs::write(&outside_file, &source).unwrap();
        let unauthorized = display_path(&outside_file);
        outside["path"] = json!(unauthorized);
        outside["request"]["path"] = json!(unauthorized);
        assert!(run(outside).is_err());
        let first = while_rebinding(&scope, ask(), false).unwrap();
        assert_eq!(first["items"][0]["signatures"][0], "run(Long)", "{first}");
        let confirm = json!({"op":"editorConfirm","path":path,"epoch":first["epoch"],"id":"query"});
        assert_eq!(
            while_rebinding(&scope, confirm.clone(), false).unwrap(),
            true
        );
        assert!(while_rebinding(&scope, confirm.clone(), true).is_err());
        assert!(while_rebinding(&scope, ask(), true).is_err());
        assert!(
            scope
                .confirm(
                    old_seq,
                    &json!({"op":"confirm","path":path,"epoch":first["epoch"]})
                )
                .is_err()
        );
        assert!(
            scope
                .confirm(
                    old_seq,
                    &json!({"op":"editorConfirm","path":path,"epoch":first["epoch"]})
                )
                .is_err()
        );
        assert!(scope.confirm(old_seq, &json!({"op":"editorConfirm","path":project,"epoch":first["epoch"],"id":"query"})).is_err());
        assert_eq!(diagnostics()["items"], json!([]));
        scope.synchronize(json!({"revision":1,"alive":["api"],"changes":[{"path":api,"docId":"api","bufferVersion":2,
            "text":"interface Api { void run(String id); }"}]})).unwrap();
        let draft_diagnostics = |doc_id: &str, version: u64| {
            run(json!({
                "op":"editor","path":api,"request":{
                    "requestId":"draft-check","docId":doc_id,"bufferVersion":version,
                    "path":api,"text":"interface Api { void run(String id); }",
                    "action":{"op":"diagnostics","scope":"file"}
                }
            }))
        };
        assert!(draft_diagnostics("api", 1).is_err());
        assert!(draft_diagnostics("caller", 2).is_err());
        assert_eq!(draft_diagnostics("api", 2).unwrap()["bufferVersion"], 2);
        let second = signature();
        assert_ne!(first["epoch"], second["epoch"]);
        assert!(scope.confirm(old_seq, &confirm).is_err());
        assert_eq!(
            second["items"][0]["signatures"][0], "run(String)",
            "{second}"
        );
        let completion = run(query(json!({"op":"completion","position":pos("n(id)")}))).unwrap();
        assert_eq!(
            completion["items"][0]["label"], "run(String)",
            "{completion}"
        );
        let errors = diagnostics();
        let error = &errors["items"][0];
        assert_eq!(error["rule"], "java.argument.type", "{errors}");
        let fix=run(query(json!({"op":"codeActions","diagnosticId":error["id"],"range":error["location"]["range"]}))).unwrap();
        assert_eq!(
            fix["items"][0]["edits"][0]["insert"], "java.lang.String.valueOf(id)",
            "{fix}"
        );
        assert_eq!(fix["items"][0]["edits"][0]["expected"], "id");
        let mut invalid = query(json!({"op":"diagnostics","scope":"file"}));
        invalid["request"]["text"] = json!("old text");
        assert!(run(invalid).is_err());
        scope
            .synchronize(json!({"revision":2,"alive":[],"changes":[]}))
            .unwrap();
        assert_eq!(diagnostics()["items"], json!([]));
        let epoch = scope.epoch.load(Ordering::Acquire);
        let changed = source.replace("Caller", "Callee");
        std::fs::write(&path, &changed).unwrap();
        // 模拟另一次符号搜索在 watcher 到达前读到了新正文。
        use sha2::{Digest, Sha256};
        scope.cache.lock().unwrap().proofs.insert(
            "Caller.java".into(),
            Sha256::digest(changed.as_bytes()).into(),
        );
        assert!(
            scope
                .confirm(
                    old_seq,
                    &json!({"op":"editorConfirm","path":path,"epoch":epoch,"id":"query"})
                )
                .is_err()
        );
        std::fs::write(&path, &source).unwrap();
        let hover = scope
            .query(
                scope.cancel(),
                json!({"op":"hover","path":path,"position":pos("run("),"source":source}),
                &Windows::default(),
                None,
            )
            .unwrap();
        let item = &hover["items"][0];
        assert_eq!(item["path"], path, "{hover}");
        assert_eq!(item["name"], "run");
        assert!(item["summary"].as_str().unwrap().contains("run("));
        assert_eq!(item["range"]["start"], json!(pos("run(")));
        let types = || {
            scope
                .query(
                    scope.cancel(),
                    json!({
                        "op":"typeDefinition","path":path,"position":pos("api;"),"source":source
                    }),
                    &Windows::default(),
                    None,
                )
                .unwrap()
        };
        let page = types();
        assert_eq!(page["items"][0]["name"], "Api", "{page}");
        assert_eq!(page["items"][0]["exact"], true);
        assert_eq!(page["status"], "ok");
        assert_eq!(page["complete"], true);
        assert_eq!(page["offset"], 0);
        let verify = json!({"op":"confirm","path":api,"epoch":page["epoch"]});
        let ticket = page["ticket"].as_u64().unwrap();
        assert_eq!(scope.confirm(ticket, &verify).unwrap(), true);
        scope
            .synchronize(json!({"revision":3,"alive":["api"],"changes":[
                {"path":api,"docId":"api","bufferVersion":3,"text":"interface Other {}"}
            ]}))
            .unwrap();
        assert!(scope.confirm(ticket, &verify).is_err());
        let missing = types();
        assert_eq!(missing["status"], "partial", "{missing}");
        assert_eq!(missing["complete"], false);
        assert_eq!(missing["items"], json!([]));
        assert!(missing["reason"].is_string());
        // Drive real Java provider pagination. A dismissed popup can still own
        // an idle continuation after the first editor request has returned.
        let methods = (0..151)
            .map(|i| format!("void run{i}(Long id);"))
            .collect::<String>();
        let many = format!("interface Api {{ void run(Long id); {methods} }}");
        scope
            .synchronize(json!({"revision":4,"alive":["api"],"changes":[
                {"path":api,"docId":"api","bufferVersion":4,"text":many}
            ]}))
            .unwrap();
        let completions = |id: &str, cursor: Option<&str>| {
            let mut q = query(json!({"op":"completion","position":pos("n(id)")}));
            q["request"]["requestId"] = json!(id);
            q["request"]["cursor"] = json!(cursor);
            run(q)
        };
        let dismissed = completions("dismissed", None).unwrap();
        let kept = completions("kept", None).unwrap();
        scope.cancel_editor("dismissed").unwrap();
        assert!(completions("dismissed", Some(dismissed["nextCursor"].as_str().unwrap())).is_err());
        let seq = scope.cancel();
        let check = json!({"op":"editorConfirm","path":path,"epoch":kept["epoch"],"id":"kept"});
        assert_eq!(scope.confirm(seq, &check).unwrap(), true);
        let cursor = kept["nextCursor"].as_str().unwrap();
        let tail = completions("kept", Some(cursor)).unwrap();
        assert!(tail["nextCursor"].is_null());
        assert_eq!(
            kept["items"].as_array().unwrap().len() + tail["items"].as_array().unwrap().len(),
            152
        );
        assert!(completions("kept", Some(cursor)).is_err());
        let revoked = completions("revoked", None).unwrap();
        let interrupted = scope.with_editor("active", |token| {
            scope.fence_reads();
            assert!(token.cancelled());
            Ok(())
        });
        assert!(interrupted.is_err());
        assert!(completions("revoked", Some(revoked["nextCursor"].as_str().unwrap())).is_err());
        drop(scope);
        shutdown();
        assert!(released());
        return;
    }
    if phase == "drafts" {
        let folder = Path::new(binding["root"].as_str().unwrap());
        let path = display_path(&folder.join("Item.java"));
        let source = "class Item { void pendingEdit(){} }";
        let update = |revision, version, path: &str, text: &str| {
            json!({
                "revision":revision, "alive":["a"], "changes":[
                    {"docId":"a","path":path,"text":text,"bufferVersion":version}
                ]
            })
        };
        let epoch = scope.epoch.load(Ordering::Acquire);
        assert_eq!(scope.synchronize(update(1, 2, &path, source)).unwrap(), 1);
        assert_ne!(epoch, scope.epoch.load(Ordering::Acquire));
        assert!(scope.synchronize(update(1, 3, &path, "")).is_err());
        assert!(scope.synchronize(update(2, 1, &path, "")).is_err());
        assert!(scope.synchronize(update(2, 2, &path, "stale")).is_err());
        assert!(
            scope
                .synchronize(update(
                    2,
                    3,
                    &display_path(&data.join("configuration/preferences.json")),
                    source
                ))
                .is_err()
        );
        let response = scope
            .query(
                scope.cancel(),
                json!({
                    "op":"outline","path":path,"source":source
                }),
                &Windows::default(),
                Some((next_view(), Cancellation::default())),
            )
            .unwrap();
        assert!(
            response["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["name"] == "pendingEdit"),
            "{response}"
        );
        let (drafts, _) = scope
            .overlays(&Windows::default(), &scope.root, true)
            .unwrap();
        assert_eq!(drafts["Item.java"].as_ref(), source);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "class Item { void work(){} }"
        );
        scope
            .synchronize(json!({"revision":3,"alive":[],"changes":[]}))
            .unwrap();
        assert!(
            scope
                .overlays(&Windows::default(), &scope.root, true)
                .unwrap()
                .0
                .is_empty()
        );
        drop(scope);
        shutdown();
        assert!(released());
        return;
    }
    if phase == "markers" {
        let bound = Path::new(binding["root"].as_str().unwrap());
        let search = |input| scope.query(scope.cancel(), input, &Windows::default(), None);
        let path = display_path(&bound.join("client.js"));
        let marker = search(json!({"op":"routeSearch","query":"/","markerPath":path})).unwrap();
        assert_eq!(marker["complete"], false);
        assert_eq!(marker["items"][0]["path"], path, "{marker}");
        assert_eq!(scope.cache.lock().unwrap().disk.len(), 1);
        assert!(search(json!({"op":"routeSearch","query":"/","markerPath":display_path(&base.join("outside.js"))})).is_err());
        let all = search(json!({"op":"routeSearch","query":"/"})).unwrap();
        assert!(
            all["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["path"] == path)
        );
        assert!(scope.cache.lock().unwrap().disk.len() >= 68);
        drop(scope);
        shutdown();
        assert!(released());
        return;
    }
    if matches!(phase.as_str(), "oversize" | "manifest_warm") {
        // Use the authorized path returned by bind. Windows TEMP may contain
        // an 8.3 alias or casing that differs from the canonical grant root.
        let bound_root = Path::new(binding["root"].as_str().unwrap());
        assert_eq!(
            bound_root.canonicalize().unwrap(),
            root.canonicalize().unwrap()
        );
        let page = scope
            .query(
                scope.cancel(),
                json!({
                    "op":"relations", "source":"interface Api { void run(); }",
                    "path":display_path(&bound_root.join("Api.java")),
                    "visible":{"start":{"line":0,"character":0},"end":{"line":0,"character":29}}
                }),
                &Windows::default(),
                Some((next_view(), Cancellation::default())),
            )
            .unwrap();
        let files = {
            let cache = scope.cache.lock().unwrap();
            assert!(cache.disk.is_empty());
            let d = &cache.domain.as_ref().unwrap().0;
            let (hits, misses, writes) = d.stats().unwrap();
            let parses = d.parses()[0];
            eprintln!(
                "phase={phase} nonresident java parses={parses} hits={hits} misses={misses} writes={writes}"
            );
            if phase == "manifest_warm" {
                assert_eq!(parses, 0);
                assert!(hits >= 2);
            } else {
                assert!(parses >= 2 && writes >= 2);
            }
            cache.inventory.clone().unwrap()
        };
        // The provider proves direct overrides but deliberately does not
        // claim complete knowledge of inherited bodies or external mappings.
        assert_eq!(page["complete"], false, "{page}");
        assert!(
            page["reason"]
                .as_str()
                .is_some_and(|r| r.contains("Explicit overrides")),
            "{page}"
        );
        assert!(
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["name"] == "run"
                    && r["down"] == true
                    && r["exact"] == true
                    && r["line"] == 2
                    && r["relative"] == "zzImpl.java"),
            "{page}"
        );
        scope.invalidate();
        assert!(!files.valid());
        assert!(files.read_source(Language::Java, "Api.java").is_err());
        drop(scope);
        shutdown();
        assert!(released());
        return;
    }
    let result = scope
        .query(
            scope.cancel(),
            json!({"op":"rebuild"}),
            &Windows::default(),
            None,
        )
        .unwrap();
    assert_eq!(result["indexed"], 2);
    {
        let cache = scope.cache.lock().unwrap();
        let d = &cache.domain.as_ref().unwrap().0;
        assert_eq!(d.memory_only(), phase == "memory");
        eprintln!(
            "host phase={phase} parses={:?} disk={:?}",
            d.parses(),
            d.stats()
        );
        match phase.as_str() {
            "warm" => {
                assert_eq!(d.parses(), [0, 0, 0]);
                assert!(d.stats().unwrap().0 >= 2)
            }
            "edit" => assert_eq!(d.parses(), [0, 1, 0]),
            "revoke" | "clear" => assert_eq!(d.parses(), [0, 0, 0]),
            _ => assert_eq!(d.parses(), [1, 1, 0]),
        }
    }
    if phase == "clear" || phase == "revoke" {
        let home = local.join("navigation-v1");
        let database = std::fs::read_dir(&home).unwrap()
            .map(|entry| entry.unwrap().path().join("index-v1.sqlite"))
            .find(|path| path.is_file()).unwrap();
        let unrelated = database.with_file_name("other.txt");
        std::fs::write(&unrelated, b"keep").unwrap();
        if phase == "clear" {
            lifecycle::clear(&scope, &mut scope.cache.lock().unwrap()).unwrap();
            assert!(!database.exists());
            assert_eq!(std::fs::read(&unrelated).unwrap(), b"keep");
            scope.invalidate();
            let page = scope.query(scope.cancel(), json!({"op":"rebuild"}), &Windows::default(), None).unwrap();
            assert_eq!(page["persistent"], true);
            assert_eq!(scope.cache.lock().unwrap().domain.as_ref().unwrap().0.parses(), [1, 1, 0]);
            assert!(!database.exists(), "cleared generation must never be reused");
        }
    }
    if phase == "revoke" {
        // 模拟已进入语言查询的读取者：撤权不得等待缓存锁或提前丢掉待清理的域。
        let epoch = scope.epoch.load(Ordering::Acquire);
        let cache = scope.cache.lock().unwrap();
        let _reading = scope
            .reads
            .begin(
                scope.request.load(Ordering::Acquire),
                Cancellation::default(),
            )
            .unwrap();
        let files = Inventory::capture(
            &scope.root,
            &["Item.java".to_owned()],
            language,
            scope.epoch.clone(),
            epoch,
            scope.reads.clone(),
            || true,
        )
        .unwrap();
        assert!(files.read_source(Language::Java, "Item.java").is_ok());
        let editor = Cancellation::default();
        scope
            .editor_requests
            .lock()
            .unwrap()
            .insert("active".into(), editor.clone());
        let workspace =
            json!({"version":1,"recent":[],"favorites":[],"removedProjects":[{"path":project}]});
        workspace_will_change(&data, None, Some(&workspace.to_string()));
        assert!(cache.domain.is_some());
        assert!(editor.cancelled());
        assert!(!files.valid());
        assert!(files.read_source(Language::Java, "Item.java").is_err());
        drop(_reading);
        drop(cache);
        assert!(scope.verify().is_err());
        assert!(active().is_none());
    }
    drop(scope);
    shutdown();
    assert!(released());
    if phase == "revoke" {
        let home = local.join("navigation-v1");
        let dirs: Vec<_> = std::fs::read_dir(home).unwrap()
            .map(|e| e.unwrap().path()).filter(|p| p.is_dir()).collect();
        assert!(dirs.iter().all(|p| !p.join("index-v1.sqlite").exists()));
        assert!(dirs.iter().any(|p| p.join("other.txt").is_file()));
    }
}

// One isolated child, one temporary grant. Reuse the tiny filler files and
// invalidate the snapshot between cases; no warm cache or prior phases needed.
fn admission_boundaries() {
    use std::fs;
    const API: &str = "interface Api { void run(); }";
    const IMPL: &str = "class Impl implements Api { public void run() {} }";
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("root");
    let data = tmp.path().join("host");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&data).unwrap();
    let project = display_path(&root.canonicalize().unwrap());
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    lifecycle::policy(&data, None, false);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let api = display_path(&scope.root.join("Api.java"));
    let target = scope.root.join("zzImpl.java");
    fs::write(root.join("Api.java"), API).unwrap();
    let verify = |case: &str, streamed: bool, implementation: &str| {
        fs::write(&target, implementation).unwrap();
        scope.invalidate();
        let seq = scope.cancel();
        let page = scope.query(seq, json!({
            "op":"relations","path":api,"source":API,
            "visible":{"start":{"line":0,"character":0},"end":{"line":0,"character":API.len()}}
        }), &Windows::default(), Some((next_view(), Cancellation::default()))).unwrap();
        assert_eq!(
            scope.cache.lock().unwrap().inventory.is_some(),
            streamed,
            "{case}"
        );
        let hit = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| {
                row["name"] == "run"
                    && row["down"] == true
                    && row["exact"] == true
                    && row["path"] == display_path(&target)
            })
            .unwrap_or_else(|| panic!("{case}: {page}"));
        let confirm = json!({"op":"confirm","path":hit["path"],"epoch":hit["epoch"]});
        assert_eq!(scope.confirm(seq, &confirm).unwrap(), true, "{case}");
        // Change the same number of bytes before any watcher notification.
        fs::write(&target, implementation.replace("run", "old")).unwrap();
        assert!(scope.confirm(seq, &confirm).is_err(), "{case}");
    };

    for extra in 0..=1 {
        let padded = format!("{}\n{IMPL}", " ".repeat(2_000_000 + extra - IMPL.len() - 1));
        verify("single file", extra == 1, &padded);
    }

    let filler = |i: usize| root.join(format!("aa{i:04}.ts"));
    for i in 0..3 {
        fs::write(filler(i), " ".repeat(1_500_000)).unwrap();
    }
    for extra in 0..=1 {
        let remainder = 6_000_000 + extra - 4_500_000 - API.len() - IMPL.len();
        fs::write(filler(3), " ".repeat(remainder)).unwrap();
        verify("aggregate bytes", extra == 1, IMPL);
    }

    // 3,998 one-byte TypeScript files and the two Java sources above.
    for i in 0..3998 {
        fs::write(filler(i), " ").unwrap();
    }
    verify("4000 files", false, IMPL);
    fs::write(filler(3998), " ").unwrap();
    verify("4001 files", true, IMPL);
    drop(scope);
    shutdown();
    assert!(released());
}

#[test]
fn lost_watch_rejects_old_symbols_and_recovers() {
    const CHILD: &str = "AAW_LOST_WATCH_SYMBOLS";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "live_navigation::persistence_test::lost_watch_rejects_old_symbols_and_recovers",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    use std::fs;
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let local = fixture.path().join("local");
    let root = fixture.path().join("root");
    for dir in [&data, &local, &root] {
        fs::create_dir_all(dir).unwrap();
    }
    let root = root.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    let file = root.join("ZTail.java");
    let original = (0..151)
        .map(|i| format!("class Needle{i:03} {{}}\n"))
        .collect::<String>();
    fs::write(&file, &original).unwrap();
    lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let run = |op| indexing::dispatch(&scope, op, None).unwrap();
    let calibrate = || {
        let mut page = run("indexStart");
        let deadline = Instant::now() + Duration::from_secs(15);
        while matches!(page["phase"].as_str(), Some("scanning" | "indexing")) {
            assert!(Instant::now() < deadline, "{page}");
            std::thread::sleep(Duration::from_millis(10));
            page = run("indexStatus");
        }
        assert_eq!(page["phase"], "ready", "{page}");
        assert_eq!(page["indexed"], 1);
    };
    let query = |seq, input| scope.query(seq, input, &Windows::default(), None);
    let first = |seq| {
        let mut page = query(seq, json!({"op":"symbolsFirst","query":"Needle"})).unwrap();
        if page["continuation"].is_number() {
            page = query(seq, json!({"op":"symbolsRest","query":"Needle",
                "epoch":page["epoch"],"continuation":seq})).unwrap();
        }
        assert_eq!(page["complete"], true);
        assert_eq!(page["total"], 151);
        page
    };
    let tail = |seq, page: &Value| {
        query(seq, json!({"op":"symbolsPage","query":"Needle",
            "epoch":page["epoch"],"ticket":seq,"offset":150}))
    };
    watch_start(&root, 17);
    calibrate();
    let old = scope.cancel();
    let page = first(old);
    assert_eq!(page["items"][0]["name"], "Needle000");
    let proof = json!({"op":"confirm","path":display_path(&file),"epoch":page["epoch"]});
    watch_end(Some(18));
    assert_eq!(scope.confirm(old, &proof).unwrap(), true);
    watch_end(Some(17));
    let updated = original.replace("Needle000", "Needle999");
    assert_eq!(original.len(), updated.len());
    fs::write(&file, updated).unwrap();
    // No changed() notification, forced invalidation or new ticket before these checks.
    assert!(scope.confirm(old, &proof).is_err());
    assert!(tail(old, &page).is_err());
    assert_eq!(run("indexStatus")["phase"], "invalidated");
    let fresh = first(scope.cancel());
    assert_ne!(fresh["epoch"], page["epoch"]);
    assert!(!fresh["items"].as_array().unwrap().iter().any(|i| i["name"] == "Needle000"));
    watch_start(&root, 19);
    calibrate();
    let ticket = scope.cancel();
    let current = first(ticket);
    let last = tail(ticket, &current).unwrap();
    assert_eq!(last["complete"], true);
    let names = [&current, &last].into_iter()
        .flat_map(|p| p["items"].as_array().unwrap())
        .map(|r| r["name"].as_str().unwrap())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(names.len(), 151);
    assert!(names.contains("Needle999") && !names.contains("Needle000"));
    for n in 1..151 {
        assert!(names.contains(format!("Needle{n:03}").as_str()));
    }
    let proof = json!({"op":"confirm","path":display_path(&file),"epoch":last["epoch"]});
    assert_eq!(scope.confirm(ticket, &proof).unwrap(), true);
    eprintln!("WATCH_PROBE old_ticket=rejected old_cursor=rejected same_length=true current=151");
}

#[test]
#[ignore = "separate Windows process, disposable public copy"]
fn q106_ready_scope() {
    q106_fixture(false);
}

#[test]
#[ignore = "own Windows process, independent of the parameterized fallback case"]
fn q106_direct_methods() {
    q106_fixture(true);
}

#[test]
#[ignore = "independent process with retired watcher and same-length replacement"]
fn q106_retired_proof() {
    q106_fixture_inner(true, true);
}
fn q106_fixture(direct: bool) {
    q106_fixture_inner(direct, false);
}
fn q106_fixture_inner(direct: bool, retire: bool) {
    use std::fs;
    use crate::language_services::inventory::Q106_READS;
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("host");
    let local = temp.path().join("local");
    let root = temp.path().join("root");
    for dir in [&root, &data, &local] { fs::create_dir(dir).unwrap(); }
    let root = root.canonicalize().unwrap();
    let api = root.join("Api.java");
    let target = root.join("zzImpl0.java");
    let (source, implementation, caller) = if direct {
        ("interface Api { void run(); }",
         "class Impl0 implements Api { public void run() {} }",
         "class Caller { Api api; void call(){ api.run(); } }")
    } else {
        ("interface Api { void run(Long id); }",
         "class Impl0 implements Api { public void run(Long id) {} }",
         "class Caller { Api api; void call(Long id){ api.run(id); } }")
    };
    fs::write(&api, source).unwrap();
    fs::write(&target, implementation).unwrap();
    fs::write(root.join("Caller.java"), caller).unwrap();
    fs::create_dir(root.join("witness")).unwrap();
    fs::create_dir(root.join("src")).unwrap();
    for n in 0..(if retire { 20 } else { 10_000 }) {
        fs::write(root.join(format!("witness/Noise{n}.java")), format!("package isolated; class Noise{n} {{}}")).unwrap();
    }
    let symbols: String = (0..151).map(|i| format!("class Needle{i:03} {{}}\n")).collect();
    fs::write(root.join("ZTail.java"), symbols).unwrap();
    std::thread::sleep(Duration::from_secs(3));
    let project = display_path(&root);
    let workspace = json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    ).unwrap();
    lifecycle::set_profile(&data, &local);
    settings::set_mask(15);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let run = |op| indexing::dispatch(&scope, op, None).unwrap();
    let start = Instant::now();
    let mut page = run("indexStart");
    let mut invalidations = 0;
    while matches!(page["phase"].as_str(), Some("scanning" | "indexing" | "invalidated")) {
        assert!(start.elapsed() < Duration::from_secs(600), "{page}");
        if page["phase"]=="invalidated" {
            invalidations += 1;
            eprintln!("Q106 recalibration {invalidations} {page}");
            assert!(invalidations <= 3);
            std::thread::sleep(Duration::from_millis(750));
            page = run("indexStart");
        } else {
            std::thread::sleep(Duration::from_millis(50));
            page = run("indexStatus");
        }
    }
    eprintln!("Q106 activation elapsed={:?}", start.elapsed());
    eprintln!("Q106 background {page}");
    assert_eq!(page["phase"], "ready");
    let prepared = scope.cache.lock().unwrap().prepared_saved;
    eprintln!("Q106 prepared at ready={prepared}");
    if direct {
        if retire {
            use hyper_lsp_core::shared::WorkspaceFiles;
            let inventory = scope.cache.lock().unwrap().inventory.clone().unwrap();
            let position = hyper_lsp_core::position(source, source.find("run").unwrap()+1).unwrap();
            let query = |seq| scope.query(seq, json!({"op":"implementation","source":source,
                "position":position,"includeCandidates":true,"path":display_path(&api)}),
                &Windows::default(), None);
            let seq = scope.cancel();
            let old = query(seq).unwrap();
            let path = display_path(&target);
            assert!(old["items"].as_array().unwrap().iter().any(|r|r["path"] == path && r["exact"] == true));
            let proof = json!({"op":"confirm","epoch":old["epoch"],"path":path});
            assert_eq!(scope.confirm(seq,&proof).unwrap(),true);
            assert!(inventory.trusted_epoch().is_some());
            indexing::coverage::mark_lost(&scope);
            assert!(inventory.trusted_epoch().is_none());
            assert!(scope.confirm(seq,&proof).is_err());
            fs::write(&target, implementation.replace("run","old")).unwrap();
            let fresh = query(scope.cancel()).unwrap();
            eprintln!("Q106 retired {:?} fresh {fresh:?}",old["epoch"]);
            assert_ne!(fresh["epoch"],old["epoch"]);
            assert!(fresh["items"].as_array().unwrap().iter().all(|r|r["path"] != path));
            return;
        }
        let caller_path = root.join("Caller.java");
        let mut missing = Vec::new();
        for attempt in 1..=2 {
            for (op, input, text, expected) in [
                ("definition", &caller_path, caller, &api),
                ("implementation", &api, source, &target),
                ("references", &api, source, &caller_path),
            ] {
                let seq = scope.cancel();
                let pos = hyper_lsp_core::position(text, text.find("run").unwrap() + 1).unwrap();
                let request = json!({"op":op,"path":display_path(input),"source":text,
                    "includeCandidates":true,"position":pos});
                Q106_READS.store(0, Ordering::Relaxed);
                let now = Instant::now();
                let result = scope.query(seq, request, &Windows::default(), None);
                let elapsed = now.elapsed();
                let streams = Q106_READS.load(Ordering::Relaxed);
                eprintln!("Q106 direct op={op} pass={attempt} elapsed={elapsed:?} streams={streams} answer={result:?}");
                let Ok(answer) = result else { missing.push(op); continue };
                if op == "definition" {
                    assert_eq!(answer["path"], display_path(expected));
                    assert_eq!(answer["text"], "interface Api { void run(); }");
                    assert_eq!(answer["range"], json!({
                        "start":{"line":0,"character":21},"end":{"line":0,"character":24}
                    }));
                    assert!(streams < 10004);
                    continue;
                }
                let valid = answer["items"].as_array().is_some_and(|items|
                    items.iter().any(|hit| hit["path"] == display_path(expected)
                        && (op == "references" || hit["exact"] == true)));
                if !valid || streams >= 10004 || answer["complete"] != true {
                    missing.push(op);
                }
            }
        }
        indexing::coverage::mark_lost(&scope);
        assert_ne!(run("indexStatus")["phase"], "ready");
        assert!(prepared && missing.is_empty(), "direct failures {missing:?}");
        return;
    }
    let mut reads = Vec::new();
    for n in 0..2 {
        let seq = scope.cancel();
        Q106_READS.store(0, Ordering::Relaxed);
        let now = Instant::now();
        let result = scope.query(seq, json!({
            "op":"relations","path":display_path(&api),"source":source,
            "visible":{"start":{"line":0,"character":0},"end":{"line":0,"character":source.len()}}
        }), &Windows::default(), Some((next_view(), Cancellation::default())));
        let files = Q106_READS.load(Ordering::Relaxed);
        eprintln!("Q106 query={n} streams={files} elapsed={:?} status={:?}",now.elapsed(),result.as_ref().map(|_| ()));
        reads.push(files);
        let rows = result.unwrap();
        let hit = rows["items"].as_array().unwrap().iter().find(|r| r["name"]=="run" && r["down"]==true && r["exact"]==true && r["path"]==display_path(&target)).unwrap_or_else(|| panic!("{rows}"));
        let proof = json!({"op":"confirm","path":hit["path"],"epoch":hit["epoch"]});
        assert_eq!(scope.confirm(seq, &proof).unwrap(), true);
        if n == 1 {
            fs::write(&target, implementation.replace("run","old")).unwrap();
            assert!(scope.confirm(seq, &proof).is_err());
            eprintln!("Q106 same-length stale proof rejected");
        }
    }
    assert_eq!(page["indexed"],10004);
    assert!(prepared);
    assert!(reads.iter().all(|n| *n < 10004), "whole inventory reread {reads:?}");
}
