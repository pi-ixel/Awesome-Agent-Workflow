// Separate processes exercise actual Desktop binding, search catalog, hosted providers
// and the shutdown hook. Native consent is supplied explicitly in this test.
use super::*;
#[test]
fn navigation_native_restart() {
    let Some(id) = std::env::var_os("AAW_NAV_TEST_NONCE") else {
        let id = uuid::Uuid::new_v4().to_string();
        for phase in [
            "memory", "cold", "warm", "edit", "revoke", "after", "oversize", "markers",
        ] {
            let ok = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "live_navigation::persistence_test::navigation_native_restart",
                    "--nocapture",
                ])
                .env("AAW_NAV_TEST_NONCE", &id)
                .env("AAW_NAV_TEST_PHASE", phase)
                .status()
                .unwrap();
            assert!(ok.success(), "{phase}");
        }
        return;
    };
    let nonce = uuid::Uuid::parse_str(id.to_str().unwrap()).unwrap();
    let phase = std::env::var("AAW_NAV_TEST_PHASE").unwrap();
    let base = std::env::temp_dir().join(format!("aaw-check-{nonce}"));
    let root = base.join("root");
    let data = base.join("host");
    let project = display_path(&root);
    if phase == "memory" {
        std::fs::create_dir(&base).unwrap();
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&data).unwrap();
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
    if phase == "oversize" {
        std::fs::write(root.join("Api.java"), "interface Api { void run(); }").unwrap();
        std::fs::write(
            root.join("Impl.java"),
            "class Impl implements Api { public void run() {} }",
        )
        .unwrap();
        std::fs::write(root.join("Large.java"), " ".repeat(512 * 1024 + 1)).unwrap();
    }
    if phase == "markers" {
        std::fs::write(root.join("client.js"), "export function list() { return request({ url: '/demo/list', method: 'get' }) }").unwrap();
        for i in 0..67 {
            std::fs::write(root.join(format!("other{i}.js")), "export const example = 42").unwrap();
        }
    }
    let consent = phase != "memory";
    let home = private::home(&data, &data, consent);
    assert_eq!(lifecycle::policy(&data, home.as_deref(), consent), consent);
    // 无需会话身份文件。登记项目也不能越权访问其他根目录或未配置的关联目录。
    let input = json!({"project":project,"root":project,"related":[]});
    if phase == "memory" {
        let other = display_path(&data);
        assert!(bind(data.clone(), json!({"project":other,"root":other})).is_err());
        assert!(bind(data.clone(), json!({"project":project,"root":other})).is_err());
        assert!(bind(data.clone(), json!({"project":project,"root":project,"related":[other]})).is_err());
    }
    let binding = bind(data.clone(), input.clone()).unwrap();
    let scope = active().unwrap();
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
        assert!(all["items"].as_array().unwrap().iter().any(|row| row["path"] == path));
        assert!(scope.cache.lock().unwrap().disk.len() >= 68);
        drop(scope);
        shutdown();
        assert!(released());
        return;
    }
    if phase == "oversize" {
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
        assert_eq!(page["complete"], false);
        assert!(page["reason"].as_str().unwrap().contains("512 KiB"));
        assert!(
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["name"] == "run" && r["down"] == true && r["exact"] == false),
            "{page}"
        );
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
            "revoke" => assert_eq!(d.parses(), [0, 0, 0]),
            _ => assert_eq!(d.parses(), [1, 1, 0]),
        }
    }
    if phase == "revoke" {
        let workspace =
            json!({"version":1,"recent":[],"favorites":[],"removedProjects":[{"path":project}]});
        workspace_will_change(&data, None, Some(&workspace.to_string()));
        assert!(scope.verify().is_err());
        assert!(active().is_none());
    }
    drop(scope);
    shutdown();
    assert!(released());
}
