use hyper_java_lsp::JavaFacts;
use hyper_lsp_core::{
    shared::{Runtime, WorkspaceFiles},
    *,
};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
};

struct Inventory {
    paths: BTreeMap<String, PathBuf>,
    reads: AtomicUsize,
}
impl WorkspaceFiles for Inventory {
    fn visit(&self, c: &Cancellation, f: &mut dyn FnMut(&str) -> Result<()>) -> Result<()> {
        for uri in self.paths.keys() {
            if c.cancelled() {
                return Err(Error::Cancelled);
            }
            f(uri)?;
        }
        Ok(())
    }
    fn read(&self, uri: &str) -> Result<Arc<str>> {
        let path = self.paths.get(uri).ok_or(Error::Denied)?;
        self.reads.fetch_add(1, Relaxed);
        Ok(std::fs::read_to_string(path)
            .unwrap_or_else(|e| panic!("{path:?} {e}"))
            .into())
    }
}

#[test]

fn hadoop() {
    let root = std::fs::canonicalize(std::env::var("Q106_ROOT").unwrap()).unwrap();
    let mut dirs = vec![root.clone()];
    let mut files = Inventory {
        paths: BTreeMap::new(),
        reads: AtomicUsize::new(0),
    };
    let mut bytes = 0;
    while let Some(dir) = dirs.pop() {
        for e in std::fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            let ty = e.file_type().unwrap();
            if ty.is_symlink() || e.file_name() == ".git" {
                continue;
            }
            let p = e.path().canonicalize().unwrap();
            let relative = p.strip_prefix(&root).unwrap();
            if ty.is_dir() {
                dirs.push(p);
            } else if ty.is_file() && (p.extension().is_some_and(|ext| ext == "java") || e.file_name()=="pom.xml") {
                bytes += e.metadata().unwrap().len();
                let uri = format!(
                    "file:///fixture/{}",
                    relative.to_str().unwrap().replace('\\', "/")
                );
                assert!(files.paths.insert(uri, p).is_none());
            }
        }
    }
    let count = files.paths.len();
    println!("SCALE files={count} bytes={bytes}");

    assert_eq!(count,12107);
    let mut good=true;
    for mode in ["exact","subtype","subset","java","full"] {
    let tmp=tempfile::tempdir().unwrap();
    let mut paths=files.paths.clone();
    if mode=="java" {paths.retain(|u,_|u.ends_with(".java"));}
    if mode=="subset" {paths.retain(|u,_|["ResourceManagerAdministrationProtocolPBServiceImpl","ResourceManagerAdministrationProtocol","RefreshQueuesRequestPBImpl","RefreshQueuesRequest","RefreshQueuesResponse"].iter().any(|n|u.ends_with(&format!("/{n}.java"))));}
    let mini=mode=="subtype"||mode=="exact";
    if mini {
        paths.clear();
        let caller=format!("package p; class Caller {{ private Api real; void call() {{ {} request = new Impl(); real.refreshQueues(request); }} }}",if mode=="exact"{"Request"}else{"Impl"});
        for (n,v) in [("Caller",caller.as_str()),("Api","package p; public interface Api { void refreshQueues(Request request); }"),("Request","package p; public class Request {}"),("Impl","package p; public class Impl extends Request {}")]{
            let path=tmp.path().join(format!("{n}.java")); std::fs::write(&path,v).unwrap(); paths.insert(format!("file:///fixture/p/{n}.java"),path);
        }
    }
    let uri=paths.keys().find(|u|u.ends_with(if mini{"/Caller.java"}else{"/ResourceManagerAdministrationProtocolPBServiceImpl.java"})).unwrap().clone();
    let files=Inventory{paths,reads:AtomicUsize::new(0)};
    let files = Arc::new(files);
    let budget = Arc::new(Budget::new(100_000_000));
    let rt = Runtime::new("W", "file:///fixture/", budget.clone()).unwrap();
    let java = JavaFacts::install(&rt, 4_000_000).unwrap();
    let session = rt.session("S").unwrap();
    let p = java.provider_with_files(session.clone(), files.clone());
    let h = p.attach("W", serde_json::Value::Null, 4_000_000).unwrap();
    let c = Cancellation::default();

    for id in ["first","hot"] {
    let snap=h.read("S",&uri).unwrap();
    let pos=hyper_lsp_core::position(&snap.text,snap.text.find("real.refreshQueues(request)").unwrap()+6).unwrap();
    let r:Request=serde_json::from_value(serde_json::json!({"contract":"H1","workspaceId":"W","revision":snap.revision,"requestId":id,"sessionId":"S","operation":"definition","document":{"uri":uri,"version":snap.version},"position":pos,"limit":50})).unwrap();
    let start=std::time::Instant::now();
    let page=collect(&p,&h,&r,&c);
    println!("DIRECT {mode} {id} files={} pos={pos:?} elapsed={:?} reads={} parses={} result={}",files.paths.len(),start.elapsed(),files.reads.swap(0,Relaxed),java.parses(),serde_json::to_string(&page).unwrap());
    good &= page.items.iter().any(|i| i.uri.ends_with(if mini{"/Api.java"}else{"/ResourceManagerAdministrationProtocol.java"}) && i.range.start.line==if mini{0}else{78} && i.confidence==Confidence::Exact);
    }
    }
    assert!(good);
}
