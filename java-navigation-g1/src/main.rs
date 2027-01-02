//! Private test transport. Fixed offline data only, never open a path from IPC.
use desktop_java_g1::{Files, Workspace};
use hyper_lsp_core::{Budget, Error, Position, Result};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead},
    path::Path,
};

fn main() {
    let budget = Budget::new(100_000_000);
    let files: Files = [
        (
            "Caller.java".into(),
            include_str!("../fixture/Caller.java").into(),
        ),
        (
            "Api.java".into(),
            include_str!("../fixture/Api.java").into(),
        ),
    ]
    .into();
    let mut workspace =
        Workspace::attach(Path::new("fixture"), "s1", files.clone(), &budget).unwrap();
    for line in io::stdin().lock().lines().map_while(|l| l.ok()) {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            break;
        };
        let string = |key: &str| msg[key].as_str().ok_or(Error::Invalid);
        let result = (|| -> Result<Value> {
            match string("op")? {
                "read" => Ok(json!(
                    files.get(string("path")?).ok_or(Error::Denied)?.as_ref()
                )),
                "cancel" => {
                    workspace.cancel();
                    Ok(Value::Null)
                }
                "invalidate" => {
                    workspace.invalidate();
                    Ok(Value::Null)
                }
                "definition" => {
                    let pos: Position = serde_json::from_value(msg["position"].clone())
                        .map_err(|_| Error::Invalid)?;
                    let answer = workspace
                        .begin(string("path")?, pos, string("source")?)?
                        .resolve();
                    Ok(workspace.commit(answer)?.map_or(
                        Value::Null,
                        |t| json!({"path":t.path,"range":t.range,"text":t.text.as_ref()}),
                    ))
                }
                _ => Err(Error::Denied),
            }
        })();
        println!("{}", result.unwrap_or(Value::Null));
    }
}
