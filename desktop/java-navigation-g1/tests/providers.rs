use desktop_java_g1::*;
use hyper_lsp_core::{Budget, Operation, Position};
use std::path::Path;
#[test]
fn real_providers() {
    let global = Budget::new(100_000_000);
    for (language, path, text) in [
        (
            Language::Java,
            "Demo.java",
            "interface A { void run(); } class B implements A { public void run(){} } class Demo { void go(A a){ a.run(); } }",
        ),
        (
            Language::Web,
            "demo.ts",
            "interface Api {} class Client implements Api {} function run(){} run();",
        ),
        (
            Language::Rust,
            "src/lib.rs",
            "trait A { fn run(&self); } struct B; impl A for B { fn run(&self) {} } fn call(){} fn go(){ call(); }",
        ),
    ] {
        let mut files: Files = [(path.into(), text.into())].into();
        if language == Language::Rust {
            files.insert(
                "Cargo.toml".into(),
                "[package]\nname='demo'\nversion='0.1.0'\nedition='2021'\n".into(),
            );
        }
        let mut w =
            Workspace::for_language(language, Path::new("fixture"), "s", files, &global).unwrap();
        for operation in [
            Operation::Definition,
            Operation::Implementation,
            Operation::References,
        ] {
            let pos = Position {
                line: 0,
                character: match (language, operation) {
                    (Language::Web, Operation::Implementation) => text.find("Api").unwrap(),
                    (Language::Rust, Operation::Definition) => text.rfind("call").unwrap(),
                    (Language::Rust, Operation::References) => text.find("call").unwrap(),
                    (_, Operation::Definition) => text.rfind("run").unwrap(),
                    _ => text.find("run").unwrap(),
                } as u32,
            };
            let pending = w.navigate(path, pos, text, operation).unwrap();
            let (items, complete) = {
                let answer = pending.resolve();
                print!("{:?} ", answer.status());
                w.candidates(answer).unwrap()
            };
            let expected = match (language, operation) {
                (Language::Java, Operation::Definition) => 19,
                (Language::Java, Operation::Implementation) => 63,
                (Language::Java, Operation::References) => 102,
                (Language::Web, Operation::Definition) => 57,
                (Language::Web, Operation::Implementation) => 23,
                (Language::Web, Operation::References) => 65,
                (Language::Rust, Operation::Definition) => 74,
                (Language::Rust, Operation::Implementation) => 55,
                (Language::Rust, Operation::References) => 92,
                _ => unreachable!(),
            };
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].0, path);
            assert_eq!(items[0].1.range.start.character, expected);
            assert_eq!(
                complete,
                language != Language::Web || operation == Operation::Definition
            );
            println!(
                "{language:?} {operation:?} {complete} {:?}",
                items
                    .iter()
                    .map(|(_, i)| (&i.name, i.range.start.character))
                    .collect::<Vec<_>>()
            );
        }
    }
    assert_eq!(global.in_use(), 0)
}
