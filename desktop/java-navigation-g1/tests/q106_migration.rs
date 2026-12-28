#![cfg(windows)]
use desktop_java_g1::{Language,domain::Domain};
use hyper_lsp_core::{Budget,Cancellation};
use std::{path::{Path,PathBuf},sync::Arc,fs,time::Instant};
fn walk(root:&Path,dir:&Path,names:&mut Vec<String>){
    for item in fs::read_dir(dir).unwrap(){
        let entry=item.unwrap();
        let path=entry.path();
        if entry.file_name()==".git" {continue}
        assert!(!path.is_symlink() && path.canonicalize().unwrap().starts_with(root));
        if path.is_dir(){walk(root,&path,names);continue}
        let n=path.strip_prefix(root).unwrap().to_str().unwrap().replace('\\',"/");
        if n.ends_with(".java") || n.ends_with(".xml") && n.contains("/src/main/resources/mapper/") { names.push(n); }
    }
}
#[test]
fn real_286(){
    let root=PathBuf::from(std::env::var_os("AAW_RUOYI").unwrap()).canonicalize().unwrap();
    let dir=PathBuf::from(std::env::var_os("RUNNER_TEMP").unwrap()).join("ruoyi-mapper-durable");
    let phase=std::env::var("PHASE").unwrap();
    if phase=="old" {fs::create_dir(&dir).unwrap();}
    assert!(dir.exists());
    let mut names=vec![];
    walk(&root,&root,&mut names); names.sort();
    assert_eq!(names.len(),286);
    assert_eq!(names.iter().filter(|n|n.ends_with(".java")).count(),266);
    let started=Instant::now();
    let budget=Arc::new(Budget::new(100_000_000));
    let mut d=Domain::open(&root,"q106-real-286",budget.clone(),Some(&dir)).unwrap();
    let mut totals=(0,0);
    for xml in [true,false] {
        let group:Vec<_>=names.iter().filter(|n|n.ends_with(".xml")==xml).cloned().collect();
        let before=d.stats().unwrap();
        for batch in group.chunks(32) {
            let r=d.index_saved_batch("background",batch,|_|Some(Language::Java),&budget,&Cancellation::default(),||true).unwrap();
            assert!(r.complete() && r.persistent && r.indexed==batch.len());
        }
        let after=d.stats().unwrap();
        let pair=(after.0-before.0,after.2-before.2);
        eprintln!("Q106 {phase} xml={xml} n={} hitsWrites={pair:?} parses={:?}",group.len(),d.parses());
        if xml {assert_eq!(pair,if phase=="old"{(0,20)}else{(20,0)});}
        else {assert_eq!(pair,if phase=="repeat"{(266,0)}else{(0,266)});}
        totals.0+=pair.0;totals.1+=pair.1;
    }
    eprintln!("Q106 {phase} totals={totals:?} elapsed={:?}",started.elapsed());
    if phase=="repeat"{assert_eq!(d.parses(),[0,0,0]);}
    drop(d);assert_eq!(budget.in_use(),0);
}