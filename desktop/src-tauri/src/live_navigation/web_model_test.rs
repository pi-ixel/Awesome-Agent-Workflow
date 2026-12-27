//! 在独立的原生导航测试进程中，以同一处 Vue 调用核对已保存和草稿中的 Web 路径映射。
use super::*;
use std::fs;

const PAGE: &str = "src/page.vue";
const SOURCE: &str = "<template><div /></template>\r\n<script setup>\r\nimport { listUser } from '@/api/user';\r\n/*😀*/ listUser();\r\n</script>";
const CONFIG: &str = "tsconfig.json";
const ORIGINAL: &str = "src/api/user.js";
const REPLACEMENT: &str = "alternate/api/user.js";
const IGNORED: &str = "node_modules/tsconfig.json";
const IGNORED_API: &str = "node_modules/api/user.js";

fn model(base: &str) -> String {
    json!({"compilerOptions":{"paths":{"@/*":[format!("{base}/*")]}}}).to_string()
}

pub(super) fn run() {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let project_root = fixture.path().join("root");
    fs::create_dir_all(&data).unwrap();
    for dir in ["src/api", "alternate/api", "node_modules/api"] {
        fs::create_dir_all(project_root.join(dir)).unwrap();
    }
    let root = project_root.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();

    fs::write(root.join(PAGE), SOURCE).unwrap();
    fs::write(root.join(CONFIG), model("src")).unwrap();
    fs::write(
        root.join(ORIGINAL),
        "export function listUser() { return 'original'; }",
    )
    .unwrap();
    fs::write(
        root.join(REPLACEMENT),
        "// 未保存的映射目标\nexport function listUser() { return 'alternate'; }",
    )
    .unwrap();
    fs::write(root.join(IGNORED), model("node_modules")).unwrap();
    fs::write(
        root.join(IGNORED_API),
        "export function listUser() { return 'ignored'; }",
    )
    .unwrap();
    fs::write(root.join("tsconfig.json.bak"), model("alternate")).unwrap();

    assert_eq!(input_language(CONFIG), Some(Language::Web));
    assert_eq!(language(CONFIG), None);
    assert_eq!(input_language("tsconfig.json.bak"), None);
    lifecycle::policy(&data, None, false);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let windows = Windows::default();
    let path = display_path(&root.join(PAGE));
    let config = display_path(&root.join(CONFIG));
    let position =
        hyper_lsp_core::position(SOURCE, SOURCE.rfind("listUser()").unwrap() + 4).unwrap();
    let definition = || {
        scope
            .query(
                scope.cancel(),
                json!({"op":"definition","path":path,"source":SOURCE,"position":position}),
                &windows,
                None,
            )
            .unwrap()
    };
    let check = |target: &str| {
        let result = definition();
        let text = fs::read_to_string(root.join(target)).unwrap();
        assert_eq!(result["path"], display_path(&root.join(target)), "{result}");
        assert_eq!(result["text"], text);
        let direct = scope
            .query(
                scope.cancel(),
                json!({"op":"definition","includeCandidates":true,"path":path,"source":SOURCE,"position":position}),
                &windows,
                None,
            )
            .unwrap();
        assert_eq!(direct, result);
        let at = text.find("listUser").unwrap();
        assert_eq!(
            result["range"],
            json!({
                "start":hyper_lsp_core::position(&text, at).unwrap(),
                "end":hyper_lsp_core::position(&text, at + "listUser".len()).unwrap()
            })
        );
    };
    assert!(
        scope
            .query(
                scope.cancel(),
                json!({"op":"documentSymbol","path":config,"source":""}),
                &windows,
                None
            )
            .is_err()
    );

    assert!(
        scope
            .editor_query(
                scope.request.load(Ordering::Acquire),
                json!({"op":"editorCapabilities","path":config}),
                &Windows::default()
            )
            .is_err()
    );
    let mut revision = 0u64;
    for streamed in [false, true] {
        if streamed {
            fs::write(root.join("filler.ts"), " ".repeat(2_000_001)).unwrap();
            changed(&[root.join("filler.ts")]);
        }
        check(ORIGINAL);
        {
            let cache = scope.cache.lock().unwrap();
            assert_eq!(cache.inventory.is_some(), streamed);
            for name in [CONFIG, PAGE, ORIGINAL, REPLACEMENT] {
                assert!(cache.saved(name), "{name}");
            }
            for excluded in [IGNORED, IGNORED_API, "tsconfig.json.bak"] {
                assert!(!cache.saved(excluded), "{excluded}");
            }
        }
        revision += 1;
        scope.synchronize(json!({"revision":revision,"alive":["config","ignored"],"changes":[
            {"path":config,"docId":"config","bufferVersion":revision,"text":model("alternate")},
            {"path":display_path(&root.join(IGNORED)),"docId":"ignored","bufferVersion":revision,"text":model("src")}
        ]})).unwrap();
        check(REPLACEMENT);
        {
            let cache = scope.cache.lock().unwrap();
            assert_eq!(cache.inventory.is_some(), streamed);
            assert!(cache.editor.contains(CONFIG) && cache.dirty.contains_key(CONFIG));
            assert!(!cache.editor.contains(IGNORED) && !cache.dirty.contains_key(IGNORED));
        }
        assert_eq!(fs::read_to_string(root.join(CONFIG)).unwrap(), model("src"));
        revision += 1;
        scope
            .synchronize(json!({"revision":revision,"alive":[],"changes":[]}))
            .unwrap();
        check(ORIGINAL);

        // 仅改变模型，不触碰调用方及候选。忽略目录内即使存在同名导出也不能跳入。
        for (base, target) in [
            ("alternate", Some(REPLACEMENT)),
            ("node_modules", None),
            ("src", Some(ORIGINAL)),
        ] {
            fs::write(root.join(CONFIG), model(base)).unwrap();
            changed(&[root.join(CONFIG)]);
            if let Some(target) = target {
                check(target);
            } else {
                assert!(definition().is_null());
            }
        }
    }
    drop(scope);
    shutdown();
    assert!(released());
}

fn probe_vite_scope(prefix: &str) {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let root = fixture.path().join("root");
    let frontend = root.join(prefix);
    fs::create_dir_all(&data).unwrap();
    fs::create_dir_all(frontend.join("src/api")).unwrap();
    let root = root.canonicalize().unwrap();
    let frontend = frontend.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    fs::write(frontend.join(PAGE), SOURCE).unwrap();
    let src = "export function listUser() { return 1; }";
    fs::write(frontend.join(ORIGINAL), src).unwrap();
    let config = frontend.join("vite.config.js");
    fs::write(&config, "import {defineConfig} from 'vite'; import path from 'node:path'; export default defineConfig({ resolve:{alias:{'@':path.resolve(__dirname,'./src')}} })").unwrap();
    lifecycle::policy(&data, None, false);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let windows = Windows::default();
    let path = display_path(&frontend.join(PAGE));
    let position = hyper_lsp_core::position(SOURCE, SOURCE.rfind("listUser()").unwrap() + 4).unwrap();
    let expected = display_path(&frontend.join(ORIGINAL));
    let lookup = |stage: &str| {
        let result = scope.query(
            scope.cancel(),
            json!({"op":"definition","path":path,"source":SOURCE,"position":position,"includeCandidates":true}),
            &windows,
            None,
        ).unwrap();
        let items = if result.get("path").is_some() { vec![result.clone()] } else { result["items"].as_array().cloned().unwrap_or_default() };
        eprintln!("VITE_SCOPE prefix={prefix:?} stage={stage} candidates={} status={} reason={}",items.len(),result["status"],result["reason"]);
        assert!(items.len() <= 1, "{result}");
        if let Some(hit) = items.first() {
            assert_eq!(hit["path"],expected,"{result}");
            assert_eq!(hit["range"]["start"]["line"],0);
        } else {
            assert!(result.is_null() || result["status"]=="partial","{result}");
        }
        items.len()
    };
    let initial = lookup("configured");
    fs::remove_file(&config).unwrap();
    changed(&[config]);
    assert_eq!(lookup("removed"),0);
    let model_path=root.join(CONFIG);
    fs::write(&model_path,model(if prefix.is_empty(){"src"}else{"frontend/src"})).unwrap();
    changed(&[model_path]);
    assert_eq!(lookup("tsconfig-control"),1);
    drop(scope);
    shutdown();
    assert!(released());
    if prefix.is_empty() {assert_eq!(initial,1);}
}

#[test]
fn probe_both_roots(){probe_vite_scope("frontend");probe_vite_scope("");}
