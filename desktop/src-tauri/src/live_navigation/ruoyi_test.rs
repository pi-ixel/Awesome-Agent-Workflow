//! Opt-in Windows acceptance of the native entry points, without a WebView.
//! Run in its own process. AAW_RUOYI is a read-only input, never a save target.
use super::*;
use std::fs;

fn stage(input: &Path, output: &Path, include_xml: bool) -> (usize, usize) {
    let (mut count, mut hits) = (0, 0);
    for entry in fs::read_dir(input).unwrap() {
        let e = entry.unwrap();
        let kind = e.file_type().unwrap();
        use std::os::windows::fs::MetadataExt;
        if e.metadata().unwrap().file_attributes() & 0x400 != 0 {
            continue;
        }
        let target = output.join(e.file_name());
        if kind.is_dir() {
            if matches!(
                e.file_name().to_str(),
                Some("target" | "node_modules" | ".git" | ".idea")
            ) {
                continue;
            }
            fs::create_dir(&target).unwrap();
            let (n, m) = stage(&e.path(), &target, include_xml);
            count += n;
            hits += m;
        } else if kind.is_file()
            && target
                .extension()
                .is_some_and(|x| x == "java" || (include_xml && x == "xml"))
        {
            let text = fs::read_to_string(e.path()).unwrap();
            hits += text.matches("selectUserById").count();
            fs::write(target, text).unwrap();
            count += 1;
        }
    }
    (count, hits)
}

fn position(source: &str, needle: &str, within: usize) -> Position {
    hyper_lsp_core::position(source, source.find(needle).unwrap() + within).unwrap()
}
fn items(page: &Value) -> &[Value] {
    page["items"].as_array().expect("expected a page")
}
fn same_path(field: &Value, expected: &str) -> bool {
    field
        .as_str()
        .is_some_and(|actual| Path::new(actual) == Path::new(expected))
}

#[test]
#[ignore = "Requires an explicit, authorized AAW_RUOYI source tree, run alone"]
fn java_native_flow() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    let data = temp.path().join("host");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&data).unwrap();
    let source = PathBuf::from(std::env::var_os("AAW_RUOYI").unwrap())
        .canonicalize()
        .unwrap();
    assert!(!root.canonicalize().unwrap().starts_with(&source));
    let (count, expected) = stage(&source, &root, false);
    assert!(count >= 266);
    // Optional public RuoYi-Vue3 src/api/system/user.js, kept outside the Java source tree.
    let client = std::env::var_os("AAW_RUOYI_USER_JS").map(|path| {
        let text = fs::read_to_string(path).unwrap();
        assert!(text.contains("/system/user/list"));
        fs::write(root.join("client.js"), &text).unwrap();
        text
    });
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    let home = private::home(&data, &data, true);
    assert!(lifecycle::policy(&data, home.as_deref(), true));
    let binding = bind(
        data.clone(),
        json!({"project":project,"root":project,"related":[]}),
    )
    .unwrap();
    let bound = Path::new(binding["root"].as_str().unwrap());
    let api = display_path(
        &bound.join("ruoyi-system/src/main/java/com/ruoyi/system/service/ISysUserService.java"),
    );
    let implementation =
        display_path(&bound.join(
            "ruoyi-system/src/main/java/com/ruoyi/system/service/impl/SysUserServiceImpl.java",
        ));
    let caller =
        display_path(&bound.join(
            "ruoyi-admin/src/main/java/com/ruoyi/web/controller/system/SysUserController.java",
        ));
    let contract = fs::read_to_string(&api).unwrap();
    let controller = fs::read_to_string(&caller).unwrap();
    let scope = active().unwrap();
    let windows = Windows::default();
    let query = |input| scope.query(scope.cancel(), input, &windows, None).unwrap();
    let start = Instant::now();
    for (path, to, line, dest, down) in [
        (&api, &implementation, 52, 127, true),
        (&implementation, &api, 127, 52, false),
    ] {
        let text = fs::read_to_string(path).unwrap();
        let page = scope
            .query(
                scope.cancel(),
                json!({"op":"relations","path":path,"source":text,
            "visible":{"start":{"line":line-1,"character":0},"end":{"line":line,"character":0}}}),
                &windows,
                Some((next_view(), Cancellation::default())),
            )
            .unwrap();
        eprintln!(
            "arrows down={down} rows={} complete={} ms={}",
            items(&page).len(),
            page["complete"],
            start.elapsed().as_millis()
        );
        if down {
            let cache = scope.cache.lock().unwrap();
            let domain = &cache.domain.as_ref().unwrap().0;
            eprintln!("first Java relation parses={:?} stats={:?}",domain.parses(),domain.stats());
        }
        for r in items(&page) {
            eprintln!(
                "match={} down={} line={} target={} exact={}",
                r["name"] == "selectUserById",
                r["down"],
                r["line"],
                same_path(&r["path"], to),
                r["exact"]
            );
        }
        assert!(items(&page).iter().any(|r| r["name"] == "selectUserById"
            && r["down"] == down
            && r["line"] == dest
            && same_path(&r["path"], to)
            && r["exact"] == true));
    }
    let method = position(&contract, "selectUserById", 4);
    let call = position(&controller, "selectUserById(userId)", 4);

    let imp = query(json!({"op":"implementation","path":api,"position":method,"source":contract}));
    let refs = query(json!({"op":"references","path":api,"position":method,"source":contract}));
    let def = query(json!({"op":"definition","path":caller,"position":call,"source":controller}));
    eprintln!(
        "java={count} impl={} refs={} definition={} ms={}",
        items(&imp).len(),
        items(&refs).len(),
        def["range"]["start"]["line"],
        start.elapsed().as_millis()
    );
    assert!(
        items(&imp)
            .iter()
            .any(|r| same_path(&r["path"], &implementation)
                && r["line"] == 127
                && r["exact"] == true)
    );
    assert_eq!(items(&refs).len(), 3);
    assert!(same_path(&def["path"], &api) && def["range"]["start"]["line"] == 51);
    let textseq = scope.cancel();
    let text = |input| scope.text_query(textseq, input, &windows).unwrap();
    let mut page =
        text(json!({"op":"text","query":"selectUserById","id":"find","extensions":"java"}));
    let mut found = 0;
    loop {
        found += items(&page).len();
        assert_eq!(page["partial"], false);
        if page["done"] == true {
            break;
        }
        page = text(json!({"op":"textPage","id":"find"}));
    }
    assert_eq!(found, expected);
    let routes = query(json!({"op":"routeSearch","query":"/system/user"}));
    eprintln!(
        "text hits={found}/{expected} routes={} complete={}",
        items(&routes).len(),
        routes["complete"]
    );
    assert!(
        items(&routes)
            .iter()
            .any(|r| same_path(&r["path"], &caller))
    );

    if let Some(client) = client {
        let web = display_path(&bound.join("client.js"));
        let catalog = query(json!({"op":"routeSearch","query":"/system/user/list"}));
        for (from, to, code) in [(&web, &caller, &client), (&caller, &web, &controller)] {
            let anchor = items(&catalog).iter().find(|row| same_path(&row["path"], from))
                .expect("missing user list endpoint");
            let result = query(json!({"op":"routes","path":from,"source":code,
                "position":anchor["range"]["start"]}));
            assert!(items(&result).iter().any(|row| same_path(&row["path"], to)));
            eprintln!("HTTP web_origin={} destinations={} complete={}",
                from == &web, items(&result).len(), result["complete"]);
        }
    }
    let mut timings = Vec::new();
    for _ in 0..20 {
        let started = Instant::now();
        let result = query(json!({"op":"definition","path":caller,"position":call,"source":controller}));
        timings.push(started.elapsed().as_micros());
        assert!(same_path(&result["path"], &api) && result["range"]["start"]["line"] == 51);
    }
    timings.sort_unstable();
    eprintln!("RuoYi native warm definition p95_us={} samples={timings:?}", timings[18]);

    let removed =
        json!({"version":1,"recent":[],"favorites":[],"removedProjects":[{"path":project}]});
    workspace_will_change(
        &data,
        Some(&workspace.to_string()),
        Some(&removed.to_string()),
    );
    assert!(scope.verify().is_err() && active().is_none());
    drop(scope);
    shutdown();
    assert!(released());
    eprintln!(
        "navigation, revoke and release OK elapsed_ms={}",
        start.elapsed().as_millis()
    );
}

#[test]
#[ignore = "Only locked public RuoYi fixture in an isolated process"]
fn java_mapper_host_contract() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    let data = temp.path().join("host");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&data).unwrap();
    let source = PathBuf::from(std::env::var_os("AAW_RUOYI").unwrap());
    let java = "ruoyi-system/src/main/java/com/ruoyi/system/mapper/SysUserMapper.java";
    let xml = "ruoyi-system/src/main/resources/mapper/system/SysUserMapper.xml";
    let other = "ruoyi-system/src/main/resources/mapper/system/OtherMapper.xml";
    let source = source.canonicalize().unwrap();
    assert!(!root.canonicalize().unwrap().starts_with(&source));
    let mode = std::env::var("AAW_MAPPER_STREAM").unwrap_or_default();
    let pressure = mode == "budget";
    if pressure {
        for file in [java, xml, "pom.xml", "ruoyi-system/pom.xml"] {
            let dest = root.join(file);
            fs::create_dir_all(dest.parent().unwrap()).unwrap();
            fs::copy(source.join(file), dest).unwrap();
        }
    } else {
        assert_eq!(stage(&source, &root, true).0, 295);
    }
    let streamed = !mode.is_empty();
    let invalid = mode == "invalid";
    if invalid {
        let dir = root.join("ruoyi-system/src/main/resources/mapper");
        fs::write(dir.join("Data.xml"), [0xff, 0xfe, 0x00]).unwrap();
        fs::write(
            dir.join("Large.xml"),
            format!("<other>{}</other>", " ".repeat(3_400_000)),
        )
        .unwrap();
    }
    let big_java = "ruoyi-system/src/main/java/example/Probe.java";
    let big_xml = "ruoyi-system/src/main/resources/mapper/Additional.xml";
    if mode == "large" || pressure {
        fs::create_dir_all(root.join(big_java).parent().unwrap()).unwrap();
        fs::write(
            root.join(big_java),
            "package example; public interface Probe { int singleQuery(); }",
        )
        .unwrap();
        let content = format!(
            "<mapper namespace=\"example.Probe\">\n<select id=\"singleQuery\">SELECT 1</select>\n<!--{}-->\n</mapper>",
            " ".repeat(if pressure { 29_000_000 } else { 3_400_000 })
        );
        fs::write(root.join(big_xml), content).unwrap();
    } else if streamed {
        fs::write(root.join("filler.ts"), " ".repeat(2_000_001)).unwrap();
    }
    let blank = "ruoyi-system/src/main/resources/mapper/system/Empty.xml";
    let missing = "ruoyi-system/src/main/resources/mapper/system/Missing.xml";
    fs::write(
        root.join(missing),
        r#"<mapper namespace=""><select id="selectUserById"/></mapper>"#,
    )
    .unwrap();
    fs::write(root.join(blank), r#"<mapper namespace="sample.Empty"/>"#).unwrap();
    fs::write(
        root.join(other),
        r#"<unrelated><select id="selectUserById"/></unrelated>"#,
    )
    .unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    let home = private::home(&data, &data, true);
    assert!(lifecycle::policy(&data, home.as_deref(), true));
    let binding = bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let bound = Path::new(binding["root"].as_str().unwrap());
    let scope = active().unwrap();
    let mut failures = Vec::new();
    let symbols = |file: &str| {
        let path = bound.join(file);
        scope.query(
            scope.cancel(),
            json!({"op":"documentSymbol","path":display_path(&path),
                "source":fs::read_to_string(path).unwrap(),"position":{"line":0,"character":0}}),
            &Windows::default(),
            None,
        )
    };
    assert!(!items(&symbols(java).unwrap()).is_empty());
    assert!(!scope.cache.lock().unwrap().deferred_mappers.is_empty());
    let session = {
        let cache = scope.cache.lock().unwrap();
        assert_eq!(cache.inventory.is_some(), streamed);
        cache.domain.as_ref().unwrap().1.clone()
    };
    let mut delayed_epoch = None;
    if pressure {
        // Run in an isolated process. The larger XML needs >58 MB for the
        // byte buffer plus Arc. A real lease leaves at most 56 MB available.
        let budget = BUDGET.get().unwrap();
        let denied = budget.denials();
        let held = budget.reserve(44_000_000).unwrap();
        let contract = fs::read_to_string(bound.join(java)).unwrap();
        let page = scope.query(
            scope.cancel(),
            json!({"op":"definition","includeCandidates":true,
                    "path":display_path(&bound.join(java)),"source":contract,
                    "position":position(&contract, "selectUserById", 1)}),
            &Windows::default(),
            None,
        );
        eprintln!(
            "MAPPER blocked used={} denied={} error={:?}",
            budget.in_use(),
            budget.denials() - denied,
            page.as_ref().err()
        );
        let page = page.unwrap();
        assert!(budget.denials() > denied);
        assert_eq!(page["complete"], false);
        assert!(page["reason"].is_string());
        assert!(items(&page).iter().any(|v| {
            same_path(&v["path"], &display_path(&bound.join(xml)))
                && v["range"]["start"]["line"] == 128
        }));
        let cache = scope.cache.lock().unwrap();
        assert!(cache.saved(xml));
        assert!(!cache.saved(big_xml));
        assert_eq!(cache.deferred_mappers, [big_xml]);
        delayed_epoch = Some(cache.epoch);
        eprintln!(
            "MAPPER pressure epoch={} denials={} acknowledged=1 deferred=1",
            cache.epoch,
            budget.denials() - denied
        );
        drop(cache);
        drop(held);
    }
    let mut admitted = None;
    let mut last_epoch = delayed_epoch;
    for (file, line, target, dest) in [
        (java, 53, xml, 129),
        (xml, 129, java, 53),
        (java, 53, xml, 129),
        (other, 1, "", 0),
    ] {
        let text = fs::read_to_string(bound.join(file)).unwrap();
        let pos = position(&text, "selectUserById", 1);
        assert_eq!(pos.line as usize + 1, line);
        let start = Instant::now();
        let result = scope.query(
            scope.cancel(),
            json!({"op":"definition","includeCandidates":true,
            "path":display_path(&bound.join(file)),"position":pos,"source":text}),
            &Windows::default(),
            None,
        );
        let elapsed = start.elapsed();
        let cache = scope.cache.lock().unwrap();
        assert!(cache.deferred_mappers.is_empty());
        if pressure {
            assert!(cache.saved(xml) && cache.saved(big_xml));
            assert!(!cache.mapper_incomplete);
        }
        assert!(Arc::ptr_eq(&session, &cache.domain.as_ref().unwrap().1));
        let current = cache.mapper_sources.as_ref().unwrap().clone();
        assert!(Arc::ptr_eq(
            admitted.get_or_insert_with(|| current.clone()),
            &current
        ));
        if let Some(previous) = last_epoch.replace(cache.epoch) {
            assert_eq!(previous, cache.epoch);
        }
        drop(cache);
        eprintln!(
            "MAPPER {file}:{line} {elapsed:?} => {:?}",
            result.as_ref().map(|v| (&v["path"], &v["range"]))
        );
        if file == other {
            assert!(result.is_err());
            assert!(!scope.cache.lock().unwrap().saved(other));
        } else if invalid {
            let page = result.unwrap();
            assert_eq!(page["complete"], false);
            assert!(page["reason"].is_string());
            assert!(items(&page).iter().any(|v| same_path(
                &v["path"],
                &display_path(&bound.join(target))
            ) && v["range"]["start"]["line"] == dest - 1));
        } else if !result.is_ok_and(|v| {
            same_path(&v["path"], &display_path(&bound.join(target)))
                && v["range"]["start"]["line"] == dest - 1
        }) {
            failures.push(file);
        }
    }
    let page = symbols(xml).unwrap();
    assert!(
        items(&page)
            .iter()
            .any(|i| i["name"] == "selectUserById" && i["kind"] == "statement")
    );
    assert!(symbols(other).is_err());
    assert!(symbols(blank).is_err());
    assert!(symbols(missing).is_err());
    assert!(!scope.cache.lock().unwrap().saved(blank));
    for (file, line, kind) in [(java, 52, "method"), (xml, 128, "statement")] {
        let path = bound.join(file);
        let input = json!({
            "op":"mapperOrigins","view":"mapper-window","path":display_path(&path),
            "source":fs::read_to_string(&path).unwrap(),"epoch":last_epoch,
            "visible":{"start":{"line":line,"character":0},"end":{"line":line+1,"character":0}}
        });
        let inspect = |input, cancel| {
            scope.query(
                scope.request.load(Ordering::Acquire),
                input,
                &Windows::default(),
                Some((next_view(), cancel)),
            )
        };
        let cancel = Cancellation::default();
        cancel.cancel();
        assert!(inspect(input.clone(), cancel).is_err());
        let mut stale = input.clone();
        stale["epoch"] = json!(0);
        assert!(inspect(stale, Cancellation::default()).is_err());
        let started = Instant::now();
        let page = inspect(input, Cancellation::default()).unwrap();
        eprintln!("MAPPER hints {file} {:?} {page}", started.elapsed());
        assert_eq!(items(&page).len(), 1);
        let row = &items(&page)[0];
        assert_eq!(row["kind"], kind);
        assert_eq!(row["name"], "selectUserById");
        assert_eq!(row["range"]["start"]["line"], line);
    }
    if !pressure {
        let ticket = scope.request.load(Ordering::Acquire);
        let input = json!({
            "op":"mapperHover","request":{"requestId":"mapper-type"},
            "path":display_path(&bound.join(xml)),"epoch":last_epoch,
            "source":fs::read_to_string(bound.join(xml)).unwrap(),
            "position":{"line":6,"character":23}
        });
        let hover = |request| scope.editor_query(ticket, request, &Windows::default());
        let page = hover(input.clone()).unwrap();
        assert_eq!(page["complete"], false);
        assert_eq!(items(&page).len(), 1);
        let row = &items(&page)[0];
        assert_eq!(row["range"]["start"], json!({"line":6,"character":21}));
        assert_eq!(row["range"]["end"], json!({"line":6,"character":28}));
        assert_eq!(row["exact"], false);
        assert_eq!(row["summary"], "public class SysUser extends BaseEntity\ncom.ruoyi.common.core.domain.entity.SysUser");
        let mut stale = input.clone();
        stale["epoch"] = json!(0);
        assert!(hover(stale).is_err());
        let mut wrong = input.clone();
        let current = input["source"].as_str().unwrap();
        let changed = current.replacen("SysUser", "SysRole", 1);
        assert_ne!(current, changed);
        assert_eq!(current.len(), changed.len());
        wrong["source"] = json!(changed);
        assert!(hover(wrong).is_err());
        let mut plain = input;
        plain["path"] = json!(display_path(&bound.join(other)));
        assert!(hover(plain).is_err());
        assert_eq!(scope.request.load(Ordering::Acquire), ticket);
    }
    if mode == "large" || pressure {
        for (start, end) in [(big_java, big_xml), (big_xml, big_java)] {
            let text = fs::read_to_string(bound.join(start)).unwrap();
            let page = scope
                .query(
                    scope.cancel(),
                    json!({"op":"definition","includeCandidates":true,
                    "path":display_path(&bound.join(start)),"source":text,
                    "position":position(&text,"singleQuery",1)}),
                    &Windows::default(),
                    None,
                )
                .unwrap();
            eprintln!(
                "MAPPER large {start} -> {} {:?}",
                page["path"], page["range"]
            );
            assert!(same_path(&page["path"], &display_path(&bound.join(end))));
        }
    }
    drop(session);
    drop(admitted);
    if mode.is_empty() {
        let path = display_path(&bound.join(xml));
        let saved = fs::read_to_string(bound.join(xml)).unwrap();
        let draft = format!("\n{saved}");
        scope
            .synchronize(json!({
                "revision":1,"alive":["mapper"],"changes":[
                    {"path":path,"docId":"mapper","bufferVersion":2,"text":draft}
                ]
            }))
            .unwrap();
        assert!(
            scope
                .confirm(
                    scope.request.load(Ordering::Acquire),
                    &json!({
                        "op":"confirm","path":path,"epoch":last_epoch
                    })
                )
                .is_err()
        );
        assert!(!items(&symbols(java).unwrap()).is_empty());
        let contract = fs::read_to_string(bound.join(java)).unwrap();
        let result = scope
            .query(
                scope.cancel(),
                json!({
                    "op":"definition","includeCandidates":true,
                    "path":display_path(&bound.join(java)),"source":contract,
                    "position":position(&contract, "selectUserById", 1)
                }),
                &Windows::default(),
                None,
            )
            .unwrap();
        assert!(same_path(&result["path"], &path));
        assert_eq!(result["range"]["start"]["line"], 129);
        assert_eq!(fs::read_to_string(bound.join(xml)).unwrap(), saved);
        assert!(symbols(xml).is_err());
    }
    drop(scope);
    shutdown();
    assert!(released());
    assert!(failures.is_empty(), "missing definitions from {failures:?}");
}
