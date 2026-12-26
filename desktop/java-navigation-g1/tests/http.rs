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
    let fill = |mut page: http::RoutePage| {
        for r in calls.iter().chain(&defs) {
            page.push(&r.uri, r, None)
        }
        page.finish(false, None).unwrap()
    };
    let (window, first) = fill(http::RoutePage::new("GET", 7, 8));
    assert_eq!(first["items"][0]["route"]["direction"], "definition");
    assert!(window.turn("GET", 8, 8, 150).is_none());
    assert!(window.turn("GET", 7, 9, 150).is_none());
    assert!(window.turn("POST", 7, 8, 150).is_none());
    let (_, page) = fill(window.turn("GET", 7, 8, 150).unwrap());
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
    for (count, dynamic) in [(251, false), (251, true), (751, false)] {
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
        let fill = |mut page: http::RoutePage| {
            let reason = web
                .visit_routes(&c, &filter, |name, r| {
                    page.push(name, &r, None);
                    Ok(())
                })
                .unwrap();
            page.finish(true, reason).unwrap()
        };
        let (mut w, first) = fill(http::RoutePage::new("/api/", 7, 1));
        assert_eq!(first["items"].as_array().unwrap().len(), 150);
        assert_eq!(first["total"], count + usize::from(dynamic));
        assert_eq!(first["complete"], !dynamic);
        if dynamic {
            assert_eq!(first["routeReason"], "dynamic route or method");
            let mut any = 0;
            web.visit_routes(&c, &http::Filter::parse("ANY /api/"), |_, r| {
                assert_eq!(r.method, "ANY");
                any += 1;
                Ok(())
            })
            .unwrap();
            assert_eq!(any, 1);
        }
        assert!(w.turn("/api/", 8, 1, 150).is_none());
        assert!(w.turn("/api/", 7, 1, 300).is_none());
        for offset in (150..count).step_by(150) {
            let (next, page) = fill(w.turn("/api/", 7, 1, offset as u64).unwrap());
            assert_eq!(
                page["items"][0]["name"],
                format!("GET /api/{:03}", offset + 1)
            );
            assert_eq!(page["complete"], !dynamic);
            if offset == 150 {
                assert_eq!(page["items"][50]["name"], "GET /api/201");
                assert_eq!(page["items"][100]["name"], "GET /api/251");
            }
            assert!(
                next.turn("/api/", 7, 1, offset as u64 - 150)
                    .unwrap()
                    .finish(true, None)
                    .is_none()
            );
            w = next;
        }
        if count == 751 {
            let (_, prev) = fill(w.turn("/api/", 7, 1, 600).unwrap());
            assert_eq!(prev["items"][149]["name"], "GET /api/750");
        }
        c.cancel();
        assert!(web.visit_routes(&c, &filter, |_, _| Ok(())).is_err());
    }
}
