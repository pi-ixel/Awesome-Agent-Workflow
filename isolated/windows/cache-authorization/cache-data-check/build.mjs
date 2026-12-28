import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
const env=process.env;
assert.equal(env.GITHUB_EVENT_NAME,"workflow_dispatch");
assert.equal(env.GITHUB_REF,"refs/heads/codex/isolated-cache-kept-e2cf9a34");
assert.equal(env.RUNNER_ENVIRONMENT,"github-hosted");
assert.equal(env.GITHUB_ACTIONS,"true");
const head=dir=>{const r=spawnSync("git",["-C",dir,"rev-parse","HEAD"],{encoding:"utf8",windowsHide:true});assert.equal(r.status,0);return r.stdout.trim()};
assert.equal(env.GITHUB_SHA,head("../.probe"));
assert.equal(env.CANDIDATE,"e2cf9a34504918bc1f7f479fb1929db5a4279281");
assert.equal(head("."),env.CANDIDATE);
assert.equal(env.CHECKS_ONLY,"true");
assert.equal(process.platform,"win32");
assert.equal(env.TAURI_CONFIG,'{"bundle":{"resources":null}}');
const tmp=env.RUNNER_TEMP;
const original=JSON.parse(fs.readFileSync(path.join(tmp,"compiled-identity.json"),"utf8"));
assert.equal(original.commit,env.CANDIDATE);
const hash=f=>createHash("sha256").update(fs.readFileSync(f)).digest("hex");
assert.equal(original.exeSha256,hash("src-tauri/target/ci-tests/desktop-ci-tests.exe"));

const target=path.resolve("src-tauri/target");
const source="src-tauri/src/storage_location/isolated_ui.rs";
const extra="scripts/cache-data-check/cache_case.rs";
const clean=fs.readFileSync(source);
assert.equal(clean.includes(Buffer.from("fn cache_webview()")),false);
assert.equal(clean.includes(Buffer.from("fn offline_webview()")),true);
const before=hash(source);
const check=()=>assert.equal(spawnSync("git",["diff","--quiet","HEAD","--","src","src-tauri","java-navigation-g1","scripts/workbench-native"]).status,0);
check();
const queryPath="src-tauri/src/live_navigation.rs";
const queryClean=fs.readFileSync(queryPath);
const queryHash=hash(queryPath);
const queryTemp=queryClean.toString().replace("          drop(change);".trim(),'drop(change);\n        #[cfg(all(test, windows))] if draft_only { eprintln!("CACHE epoch draft previous={} current={}",previous,epoch); }').replace(/(fn confirm_file\([\s\S]*?)(        self\.check_lane\(lane, epoch\)\?;)/, '$1        #[cfg(all(test, windows))] if input["op"]=="confirm" { eprintln!("CACHE epoch confirm requested={} live={}",epoch,self.epoch.load(Ordering::Acquire)); }\n$2');
assert.equal(queryTemp.split("CACHE epoch confirm").length,2);
const probe="src-tauri/src/live_navigation/indexing.rs";
const originalProbe=fs.readFileSync(probe);
const beforeProbe=hash(probe);
const prefix="        cache.indexer.take();";
const temporary=originalProbe.toString().replace("self.epoch.store(epoch, Ordering::Release);",'self.epoch.store(epoch, Ordering::Release);\n                #[cfg(all(test, windows))] eprintln!("CACHE epoch catalog {}",epoch);').replace('        let pass = Arc::new(Pass {','        #[cfg(all(test, windows))] eprintln!("CACHE task started");\n        let pass = Arc::new(Pass {').replace(/^        cache\.indexer\.take\(\);$/m,
 `        #[cfg(all(test, windows))]
        if let Some(d) = cache.indexer.as_ref() {
            if let Ok(stats) = d.stats() {
                eprintln!("CACHE observed {}", serde_json::json!({"parses":d.parses(), "stats":stats}));
            }
        }
`+prefix);
assert.equal(temporary.split("CACHE task started").length,2);
assert.equal(temporary.split("CACHE observed").length,2);
let cmd;
try {
 fs.writeFileSync(queryPath,queryTemp);
 fs.writeFileSync(probe,temporary);
 console.log("TEMPORARY cfg(test) stats only before background domain drop",beforeProbe,hash(probe));
 fs.appendFileSync(source,fs.readFileSync(extra));
 const triple="x86_64-pc-windows-msvc";
 cmd=spawnSync("cargo",["test","--locked","--offline","--lib","--target",triple,"--no-run","--message-format=json-render-diagnostics"],{
   cwd:"src-tauri",stdio:["ignore","pipe","inherit"],encoding:"utf8",maxBuffer:32*1024*1024,windowsHide:true,
 });
} finally {fs.writeFileSync(queryPath,queryClean);assert.equal(hash(queryPath),queryHash);fs.writeFileSync(probe,originalProbe);assert.equal(hash(probe),beforeProbe);fs.writeFileSync(source,clean);assert.equal(hash(source),before);check();}
if(cmd.error) throw cmd.error;
assert.equal(cmd.status,0);
const rows=cmd.stdout.trim().split("\n").map(l=>JSON.parse(l)).filter(m=>m.reason==="compiler-artifact"&&m.profile.test&&m.executable&&m.target.name==="desktop_lib");
assert.equal(rows.length,1);
const m=rows[0];
assert.equal(m.profile.debug_assertions,true);

assert.deepEqual(m.features.slice().sort(),["default","local-navigation"]);
const exe=fs.realpathSync(m.executable);
assert.equal(fs.realpathSync(m.target.src_path),fs.realpathSync("src-tauri/src/lib.rs"));
const relative=path.relative(fs.realpathSync(target),exe);
console.log("Validated Cargo test artifact layout",relative);
assert.ok(relative && !path.isAbsolute(relative) && !relative.split(path.sep).includes(".."));
assert.ok(relative.split(path.sep).includes("debug"));
assert.ok(m.filenames.some(f=>fs.realpathSync(f)===exe));
assert.match(path.basename(exe),/^desktop_lib-[0-9a-f]+\.exe$/);
assert.ok(fs.lstatSync(exe).isFile());
const sha=hash(exe);
assert.notEqual(sha,original.exeSha256);
fs.copyFileSync(exe,path.join(tmp,"cache-test.exe"),fs.constants.COPYFILE_EXCL);
fs.writeFileSync(path.join(tmp,"cache-test.sha"),sha,{flag:"wx"});
console.log("profile",m.profile,"features",m.features,"cache test SHA256",sha);

assert.equal(original.exeSha256,hash("src-tauri/target/ci-tests/desktop-ci-tests.exe"));
console.log("Candidate",head("."),"original test",original.exeSha256,"additional test source",hash(extra),"unchanged original source",before);
