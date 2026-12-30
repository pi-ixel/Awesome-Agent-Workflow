use super::*;
use std::fs;

// The call has one exact cross-file hit, but a conditional module is unresolved.
// Let the reader see the result without turning it into an automatic jump.
pub(super) fn run() {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let project = fixture.path().join("root");
    fs::create_dir_all(&data).unwrap();
    fs::create_dir_all(project.join("src")).unwrap();
    let root = project.canonicalize().unwrap();
    let project = display_path(&root);
    let workspace =
        json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]});
    crate::storage_preferences::write_record(
        &data.join("configuration/preferences.json"),
        &json!({"aaw-desktop/workspace/v1":workspace.to_string()}),
    )
    .unwrap();
    // Each file exceeds the old 2,000,000 / 128 extraction allowance.
    let lib = format!(
        "#[cfg(windows)] mod platform;\nmod api;\nfn start(){{api::initialize();}}\n//{}",
        "z".repeat(30_000)
    );
    let source = lib.as_str();
    let api = format!("pub fn initialize(){{}}\n//{}", "x".repeat(92_000));
    let target = api.as_str();
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='sample'\nversion='0.1.0'\nedition='2024'\n",
    )
    .unwrap();
    fs::write(root.join("src/lib.rs"), source).unwrap();
    fs::write(root.join("src/api.rs"), target).unwrap();
    fs::write(root.join("src/platform.rs"), "pub fn other(){}").unwrap();
    lifecycle::policy(&data, None, false);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let windows = Windows::default();
    let path = display_path(&root.join("src/lib.rs"));
    let destination = display_path(&root.join("src/api.rs"));
    let pos = hyper_lsp_core::position(source, source.find("initialize").unwrap() + 2).unwrap();
    let query = |list: bool| {
        scope.query(scope.cancel(),json!({"op":"definition","includeCandidates":list,"path":path,"source":source,"position":pos}),&windows,None)
    };
    // Normal save and panel_window use different writer locks. Model their
    // overlapping lifetimes without relying on scheduler timing.
    for save_finishes_first in [true, false] {
        let save = editing(&path, true);
        let window = editing(&destination, true);
        let (first, last) = if save_finishes_first {
            (save, window)
        } else {
            (window, save)
        };
        assert!(
            matches!(query(true), Err(ref error) if error == STALE),
            "definition must stay stale while both writers are active"
        );
        drop(first);
        assert!(
            matches!(query(true), Err(ref error) if error == STALE),
            "definition must stay stale until the last writer exits"
        );
        drop(last);
        assert_eq!(query(true).unwrap()["items"][0]["path"], destination);
    }
    assert_eq!(query(false).unwrap(), Value::Null);
    assert!(scope.cache.lock().unwrap().largest_rust_source >= 92_000);
    let page = query(true).unwrap();
    assert_eq!(page["status"], "partial", "{page}");
    assert_eq!(page["complete"], false);
    assert!(page["reason"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(page["items"].as_array().unwrap().len(), 1, "{page}");
    assert_eq!(page["items"][0]["path"], destination);
    assert_eq!(page["items"][0]["line"], 1);
    assert!(page["items"][0]["exact"].is_boolean());
    let verify = json!({"op":"confirm","path":destination,"epoch":page["epoch"]});
    let ticket = page["ticket"].as_u64().unwrap();
    assert_eq!(scope.confirm(ticket, &verify).unwrap(), true);
    let mut preview = verify.clone();
    preview["preview"] = page["items"][0]["range"]["start"].clone();
    let excerpt = scope.confirm(ticket, &preview).unwrap();
    assert!(excerpt["text"].as_str().unwrap().contains("initialize"));
    assert!(excerpt["text"].as_str().unwrap().len() < 1024);
    assert_eq!(excerpt["epoch"], page["epoch"]);
    let bad = json!({"op":"definition","includeCandidates":true,"ticket":ticket,"epoch":page["epoch"],"path":path,"source":source,"position":pos,"offset":1});
    assert!(scope.query(ticket, bad, &windows, None).is_err());
    scope
        .synchronize(json!({"revision":1,"alive":["target"],"changes":[{
          "path":destination,"docId":"target","bufferVersion":1,"text":format!("\n{target}")
        }]}))
        .unwrap();
    assert!(scope.confirm(ticket, &verify).is_err());
    assert!(scope.confirm(ticket, &preview).is_err());
    let next = query(true).unwrap();
    assert_eq!(next["items"][0]["line"], 2, "{next}");
    assert_eq!(next["items"][0]["draft"], true);
    assert!(scope.cache.lock().unwrap().largest_rust_source > target.len() as u64);
    assert_eq!(fs::read_to_string(root.join("src/api.rs")).unwrap(), target);
    drop(scope);
    shutdown();
    assert!(released());
}
