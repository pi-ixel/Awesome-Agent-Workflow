// Run in the isolated native restart harness, with its own project and no remote tools.
use super::*;
use std::fs;

const SOURCE: &str = "class Caller { Api api; void go(Long id){ api.run(id); } }";
const CALLER: &str = "app/src/test/java/Caller.java";
const POM: &str = "app/pom.xml";

fn model(extra: &str) -> String {
    format!(
        "<project><groupId>g</groupId><artifactId>app</artifactId><dependencies><dependency><groupId>g</groupId><artifactId>lib</artifactId><scope>test</scope>{extra}</dependency></dependencies></project>"
    )
}

pub(super) fn run() {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("host");
    let project_root = fixture.path().join("root");
    fs::create_dir_all(&data).unwrap();
    for dir in ["app/src/test/java", "lib/src/test/java", "target"] {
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
    fs::write(root.join(CALLER), SOURCE).unwrap();
    fs::write(root.join(POM), model("")).unwrap();
    fs::write(
        root.join("lib/pom.xml"),
        "<project><groupId>g</groupId><artifactId>lib</artifactId></project>",
    )
    .unwrap();
    fs::write(
        root.join("lib/src/test/java/Api.java"),
        "interface Api { void run(Long id); }",
    )
    .unwrap();
    for excluded in ["target/pom.xml", "mapper.xml", "notpom.xml", "POM.XML"] {
        fs::write(root.join(excluded), "<private/>").unwrap();
    }

    assert_eq!(input_language("pom.xml"), Some(Language::Java));
    assert_eq!(input_language(POM), Some(Language::Java));
    assert_eq!(language(POM), None);
    for other in ["mapper.xml", "notpom.xml", "POM.XML", "pom.xml.bak"] {
        assert_eq!(input_language(other), None);
    }
    lifecycle::policy(&data, None, false);
    bind(data, json!({"project":project,"root":project,"related":[]})).unwrap();
    let scope = active().unwrap();
    let path = display_path(&root.join(CALLER));
    let pom = display_path(&root.join(POM));
    let pos = hyper_lsp_core::position(SOURCE, SOURCE.find("run(").unwrap()).unwrap();
    let resolves = || {
        let result = scope
            .query(
                scope.cancel(),
                json!({"op":"definition","path":path,"source":SOURCE,"position":pos}),
                &Windows::default(),
                None,
            )
            .unwrap();
        assert!(
            result.is_null()
                || result["path"] == display_path(&root.join("lib/src/test/java/Api.java")),
            "{result}"
        );
        usize::from(!result.is_null())
    };
    assert!(
        scope
            .query(
                scope.cancel(),
                json!({"op":"documentSymbol","path":pom,"source":""}),
                &Windows::default(),
                None
            )
            .is_err()
    );
    assert!(
        scope
            .editor_query(
                scope.request.load(Ordering::Acquire),
                json!({"op":"editorCapabilities","path":pom}),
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
        assert_eq!(resolves(), 0);
        {
            let cache = scope.cache.lock().unwrap();
            assert_eq!(cache.inventory.is_some(), streamed);
            assert!(cache.saved(POM) && cache.saved("lib/pom.xml"));
            for excluded in ["target/pom.xml", "mapper.xml", "notpom.xml", "POM.XML"] {
                assert!(!cache.saved(excluded));
            }
        }
        revision += 1;
        scope.synchronize(json!({"revision":revision,"alive":["pom","ignored"],"changes":[
            {"path":pom,"docId":"pom","bufferVersion":revision,"text":model("<type>test-jar</type>")},
            {"path":display_path(&root.join("target/pom.xml")),"docId":"ignored","bufferVersion":revision,"text":"<private/>"}
        ]})).unwrap();
        assert_eq!(resolves(), 1);
        assert!(
            !scope
                .cache
                .lock()
                .unwrap()
                .dirty
                .contains_key("target/pom.xml")
        );
        assert_eq!(fs::read_to_string(root.join(POM)).unwrap(), model(""));
        revision += 1;
        scope
            .synchronize(json!({"revision":revision,"alive":[],"changes":[]}))
            .unwrap();
        assert_eq!(resolves(), 0);
        fs::write(root.join(POM), model("<classifier>tests</classifier>")).unwrap();
        changed(&[root.join(POM)]);
        assert_eq!(resolves(), 1);
        fs::write(root.join(POM), model("")).unwrap();
        changed(&[root.join(POM)]);
        assert_eq!(resolves(), 0);
    }
    drop(scope);
    shutdown();
    assert!(released());
}
