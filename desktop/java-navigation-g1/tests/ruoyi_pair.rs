//! Unpack the two GitHub source archives at the revisions below into
//! AAW_RUOYI_PAIR/{RuoYi-Vue,RuoYi-Vue3} (no .git or generated files).
//! cargo test --locked --release --test ruoyi_pair -- --ignored --nocapture
//! Independent of shared_runtime::ruoyi, whose original input was not pinned.
#![cfg(windows)]
use desktop_java_g1::{
    Files,
    Language::{Java, Web},
    domain::Domain,
    http,
};
use hyper_lsp_core::{Budget, Cancellation};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path, sync::Arc};

// SHA-256 over sorted "relative/path hex_sha256_of_bytes\n" entries.
// The digest includes assets, not just the source files loaded by the host.
const INPUTS: [(&str, &str, &str); 2] = [
    (
        "RuoYi-Vue",
        "e7e155063cfd8d6993625835b5bd3910260cc981",
        "a5f0d7f26083af487c14534e0eea46245a560b484d688a724b3c082edf1b92d0",
    ),
    (
        "RuoYi-Vue3",
        "2bdbc4b845194759001237fe0a0472509a057e52",
        "112d8feb2e98edb2452aebabc845012ae2311a591b4bd8c2d282da44de97ea69",
    ),
];

fn collect(root: &Path, dir: &Path, manifest: &mut BTreeMap<String, String>, files: &mut Files) {
    for item in fs::read_dir(dir).unwrap() {
        let item = item.unwrap();
        let kind = item.file_type().unwrap();
        let path = item.path();
        assert!(!kind.is_symlink() && path.canonicalize().unwrap().starts_with(root));
        if kind.is_dir() {
            collect(root, &path, manifest, files);
            continue;
        }
        assert!(kind.is_file());
        let name = path
            .strip_prefix(root)
            .unwrap()
            .to_str()
            .unwrap()
            .replace('\\', "/");
        let bytes = fs::read(&path).unwrap();
        manifest.insert(name.clone(), format!("{:x}", Sha256::digest(&bytes)));
        if matches!(
            path.extension().and_then(|v| v.to_str()),
            Some("java" | "js" | "vue" | "ts" | "jsx" | "tsx")
        ) {
            files.insert(name, String::from_utf8(bytes).unwrap().into());
        }
    }
}

fn sources(root: &Path, (folder, rev, expected): (&str, &str, &str)) -> Files {
    let dir = root.join(folder);
    assert!(!dir.is_symlink() && dir.canonicalize().unwrap().starts_with(root));
    let mut manifest = BTreeMap::new();
    let mut files = Files::new();
    collect(&dir, &dir, &mut manifest, &mut files);
    let mut hash = Sha256::new();
    for (name, digest) in manifest {
        hash.update(format!("{name} {digest}\n"));
    }
    assert_eq!(
        format!("{:x}", hash.finalize()),
        expected,
        "expected {folder} at {rev}"
    );
    files
        .into_iter()
        .map(|(name, text)| (format!("{folder}/{name}"), text))
        .collect()
}

// #892 (07c3f3e172fc3c13cec2c550a7b341c7d45fcc1b), run 52277996576.
// Side, HTTP verb, route, relative URI, zero-based UTF-16 start and end.
// Sort without deduplication to catch a lost route replaced by a duplicate.
fn compare(mut rows: Vec<String>) {
    let expected: Vec<_> = include_str!("ruoyi/routes.jsonl").lines().collect();
    rows.sort();
    assert_eq!(rows.len(), expected.len());
    for (got, want) in rows.iter().zip(expected) {
        assert_eq!(got, want);
    }
}

#[test]
#[ignore = "requires both pinned RuoYi source archives"]
fn pinned_pair() {
    let root = std::path::PathBuf::from(std::env::var_os("AAW_RUOYI_PAIR").unwrap())
        .canonicalize()
        .unwrap();
    let [java, web] = INPUTS.map(|input| sources(&root, input));
    assert_eq!((java.len(), web.len()), (266, 165));
    let cache = tempfile::tempdir().unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    for pass in 0..2 {
        let mut d = Domain::open(&root, "pinned-pair", budget.clone(), Some(cache.path())).unwrap();
        d.save(Java, &java).unwrap();
        d.save(Web, &web).unwrap();
        let session = d.session("pair").unwrap();
        let cancel = Cancellation::default();
        // Both providers must observe the same workspace revision.
        let j = d.bind(Java, "pair", session.clone(), None).unwrap();
        let w = d.bind(Web, "pair", session, None).unwrap();
        let defs = j.routes_matching(&cancel, "/").unwrap();
        let calls = w.routes_matching(&cancel, "/").unwrap();
        eprintln!(
            "pass={pass} facts={}/{} parses={:?} stats={:?}",
            defs.len(),
            calls.len(),
            d.parses(),
            d.stats()
        );
        let mut rows = Vec::new();
        for (side, from, to) in [("J", &defs, &calls), ("W", &calls, &defs)] {
            for r in from {
                let path = url::Url::parse(&r.uri)
                    .unwrap()
                    .to_file_path()
                    .unwrap()
                    .canonicalize()
                    .unwrap();
                let relative = path
                    .strip_prefix(&root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/");
                rows.push(
                    serde_json::json!([
                        side,
                        r.method,
                        r.path,
                        relative,
                        r.range.start.line,
                        r.range.start.character,
                        r.range.end.line,
                        r.range.end.character
                    ])
                    .to_string(),
                );
            }
            for (verb, path, excluded) in [
                ("GET", "/system/user/list", "PATCH"),
                ("POST", "/system/user", "PUT"),
                ("PUT", "/system/user", "POST"),
            ] {
                let src = from
                    .iter()
                    .find(|r| r.path == path && r.method == verb)
                    .unwrap();
                let hits = http::matches(src, to);
                assert_eq!(
                    hits.iter().filter(|r| http::precise(src, r)).count(),
                    1,
                    "pass={pass} {side} {verb} {path} hits={}",
                    hits.len()
                );
                assert!(!hits.iter().any(|r| r.method == excluded));
            }
        }
        let fill = |mut page: http::RoutePage| {
            for r in defs.iter().chain(&calls) {
                page.push(&r.uri, r, None)
            }
            page.finish(false, None).unwrap()
        };
        let (pages, first) = fill(http::RoutePage::new("/", 1, 2));
        assert_eq!(first["total"], rows.len());
        let mut visible = first["items"].as_array().unwrap().clone();
        assert_eq!(visible.len(), 150);
        assert!(pages.turn("/", 2, 2, 150).is_none());
        let (_, last) = fill(pages.turn("/", 1, 2, 150).unwrap());
        visible.extend(last["items"].as_array().unwrap().iter().cloned());
        assert_eq!(visible.len(), rows.len());
        for r in defs.iter().chain(&calls) {
            assert!(visible.iter().any(|item| item["path"] == r.uri
                && item["range"] == serde_json::json!(r.range)
                && item["name"] == format!("{} {}", r.method, r.path)
                && item["route"]["direction"] == serde_json::json!(r.direction)
                && item["route"]["uncertain"] == !http::precise(r, r)));
        }
        compare(rows);
        if pass == 1 {
            assert_eq!(d.parses(), [0; 3]);
            assert_eq!(d.stats().unwrap().2, 0);
        }
    }
}
