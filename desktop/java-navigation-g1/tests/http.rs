use desktop_java_g1::*;
use hyper_lsp_core::{Budget, Cancellation, Route};
use std::{fs, path::Path};
fn gather(root: &Path, dir: &Path, files: &mut Files) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            gather(root, &path, files)
        } else if path.extension().is_some_and(|ext| ext == "java") {
            files.insert(
                path.strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/"),
                fs::read_to_string(path).unwrap().into(),
            );
        }
    }
}
#[test]
#[ignore = "requires routes.ps1 -Samples"]
fn ruoyi() {
    let root = Path::new("upstream.local/ruoyi");
    let mut files = Files::new();
    gather(root, root, &mut files);
    assert_eq!(files.len(), 266);
    let budget = Budget::new(100_000_000);
    let attach = |lang, files| {
        Workspace::for_scope(lang, root, "S1", files, &budget, "W1".into(), 7).unwrap()
    };
    let java = attach(Language::Java, files);
    let web = attach(
        Language::Web,
        ["user", "role"]
            .map(|p| {
                let path = format!("src/api/system/{p}.js");
                let text = fs::read_to_string(root.join(&path)).unwrap();
                (path, text.into())
            })
            .into(),
    );
    let c = Cancellation::default();
    let defs = java.routes(&c).unwrap();
    let calls = web.routes(&c).unwrap();
    let filter = http::Filter::parse("get /system/user");
    for (w, all) in [(&java, &defs), (&web, &calls)] {
        let selected = w.routes_matching(&c, filter.path).unwrap();
        assert!(selected.iter().all(|r| r.path.contains(filter.path)));
        assert_eq!(
            selected.len(),
            all.iter().filter(|r| r.path.contains(filter.path)).count()
        );
        assert!(
            selected
                .iter()
                .any(|r| filter.accepts(r) && r.path == "/system/user/list")
        );
        assert!(
            !selected
                .iter()
                .any(|r| http::Filter::parse("PATCH /system/user/list").accepts(r))
        );
    }
    let facts = calls
        .iter()
        .chain(&defs)
        .map(|r| (r.uri.clone(), r.clone()))
        .collect();
    let mut window = http::Window::new("GET", 7, 8, false, facts);
    assert_eq!(
        window.page()["items"][0]["route"]["direction"],
        "definition"
    );
    assert!(window.turn("GET", 8, 8, 150).is_none());
    assert!(window.turn("GET", 7, 9, 150).is_none());
    assert!(window.turn("POST", 7, 8, 150).is_none());
    let page = window.turn("GET", 7, 8, 150).unwrap();
    assert_eq!(page["complete"], false);
    assert_eq!(page["items"][0]["route"]["direction"], "call");
    println!(
        "{} actual definitions, {} actual calls",
        defs.len(),
        calls.len()
    );
    let verify = |w: &Workspace, facts: &[Route], path: &str| -> Vec<usize> {
        let expected: Vec<Route> = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        expected
            .iter()
            .map(|e| {
                facts
                    .iter()
                    .position(|f| {
                        let mut actual = serde_json::to_value(f).unwrap();
                        actual["uri"] =
                            format!("file:///fixture/{}", w.resolve_path(&f.uri).unwrap()).into();
                        actual == serde_json::to_value(e).unwrap()
                    })
                    .unwrap_or_else(|| panic!("missing {e:?}"))
            })
            .collect()
    };
    assert_eq!(defs.len(), 147);
    assert_eq!(
        verify(
            &java,
            &defs,
            "../../../hyper-java-lsp/docs/g2/java-definitions.json"
        )
        .len(),
        147
    );
    let cases = verify(
        &web,
        &calls,
        "../../../hyper-web-lsp/docs/g2/web-calls.json",
    );
    assert_eq!(cases.len(), 17);
    for i in cases {
        let a = &calls[i];
        let f = http::matches(a, &defs);
        let b = f[0];
        assert_eq!(a.path, b.path);
        assert_eq!(http::matches(b, &calls)[0].uri, a.uri);
        assert_eq!(http::matches(b, &calls)[0].range, a.range);
        for (key, val) in [
            ("workspaceId", "W2".into()),
            ("revision", 8.into()),
            ("method", "PATCH".into()),
            ("path", format!("{}/", a.path).into()),
        ] {
            let mut copy = serde_json::to_value(a).unwrap();
            copy[key] = val;
            let wrong: Route = serde_json::from_value(copy).unwrap();
            assert!(!wrong.compatible(b) && !b.compatible(&wrong));
        }
    }
}

#[test]
fn probe_pair() {
    let root = Path::new("fixture");
    let budget = Budget::new(100_000_000);
    let facts = |lang, path: &str, src: &str| {
        let w = Workspace::for_scope(
            lang,
            root,
            "S1",
            [(path.to_string(), src.into())].into(),
            &budget,
            "W1".into(),
            12,
        )
        .unwrap();
        w.routes(&Cancellation::default()).unwrap()
    };
    let a = facts(
        Language::Java,
        "DemoController.java",
        r#"@RestController
@RequestMapping("/demo")
public class DemoController {
@GetMapping("/list")
public String listing(){return "";}
}"#,
    );
    let b = facts(
        Language::Web,
        "demo.js",
        "import request from '@/utils/request'\nexport function listing() { return request({url: '/demo/list', method: 'get'}) }",
    );
    println!("{a:?} {b:?}");
    assert_eq!(http::matches(&a[0], &b).len(), 1);
    assert_eq!(http::matches(&b[0], &a).len(), 1);
}

#[test]
fn web_pages() {
    for (count, dynamic) in [(251, false), (251, true), (602, false)] {
        let mut text: String = (1..=count)
            .map(|i| format!("fetch('/api/{i:03}');\n"))
            .collect();
        if dynamic {
            text.push_str("fetch(base+'/api/x',{method:m})")
        }
        let budget = Budget::new(100_000_000);
        let web = Workspace::for_scope(
            Language::Web,
            Path::new("fixture"),
            "S1",
            [("a.ts".into(), text.into())].into(),
            &budget,
            "W1".into(),
            12,
        )
        .unwrap();
        let c = Cancellation::default();
        let filter = http::Filter::parse("/api/");
        let (items, reason) = web.route_facts(&c, &filter, 601).unwrap();
        assert_eq!(items.len(), if dynamic { 252 } else { count.min(601) });
        if dynamic {
            assert_eq!(reason.as_deref(), Some("dynamic route or method"));
            assert!(items.iter().any(|r| r.method == "ANY"));
            let (any, _) = web
                .route_facts(&c, &http::Filter::parse("ANY /api/"), 601)
                .unwrap();
            assert_eq!(any.len(), 1);
        } else {
            assert_eq!(reason.is_some(), count > 600)
        }
        let mut w = http::Window::new(
            "/api/",
            7,
            1,
            reason.is_none(),
            items.into_iter().map(|r| (r.uri.clone(), r)).collect(),
        );
        assert_eq!(w.page()["items"].as_array().unwrap().len(), 150);
        assert!(w.turn("/api/", 8, 1, 150).is_none());
        let page = w.turn("/api/", 7, 1, 150).unwrap();
        assert_eq!(page["items"][50]["name"], "GET /api/201");
        assert_eq!(page["items"][100]["name"], "GET /api/251");
        assert_eq!(page["complete"], !dynamic && count <= 600);
        if count > 600 {
            assert_eq!(page["total"], 600);
            assert_eq!(page["routeReason"], "limit");
        }
        c.cancel();
        assert!(web.route_facts(&c, &filter, 601).is_err());
    }
}
