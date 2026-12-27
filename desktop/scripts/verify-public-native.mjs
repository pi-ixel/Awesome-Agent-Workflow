import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const variant=process.argv[2]==="--variant";
const release=variant||process.argv[2]==="--release";
const trial=process.argv[3];
if(trial) assert.ok(release && /^(dirty|clean)-[1-5]$/.test(trial));
const profile=variant?"variant":release?"release":"debug";
assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
assert.equal(process.env.GITHUB_REF,"refs/heads/codex/desktop-latency-cf4cfc3b");
assert.equal(process.env.GITHUB_EVENT_NAME,"workflow_dispatch");
assert.equal(process.env.CHECKS_ONLY,"true");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(desktop, "scripts/public-workbench");
if(!release) fs.cpSync(path.join(desktop, "scripts/workbench-native"), scripts, {recursive: true, force:false, errorOnExist:true});
if(!release) for (const f of ["launch.ps1","app.js","TreeProbe.cs"]) fs.copyFileSync(path.join(desktop, "scripts/public-data-check", f),path.join(scripts,f));
assert.ok(process.env.RUNNER_TEMP);
const root = path.join(process.env.RUNNER_TEMP, variant?"public-variant":release?"public-release":"public-workbench");
const output = path.join(root, "ui-dist");
const compiled = release ? path.join(process.env.RUNNER_TEMP,"release-test.exe") : path.join(
  desktop,
  "src-tauri/target/ci-tests/desktop-ci-tests.exe",
);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hash = (name) => sha(fs.readFileSync(name));
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: desktop,
  encoding: "utf8",
}).trim();
assert.equal(process.platform, "win32");
assert.equal(commit, process.env.CANDIDATE);
if(!trial) fs.mkdirSync(root);
const exe = path.join(root, "desktop-i1.exe");
if(!trial) fs.copyFileSync(compiled, exe, fs.constants.COPYFILE_EXCL);
const exeSha256 = hash(compiled);
assert.equal(hash(exe), exeSha256);

// The isolated host intentionally has no enterprise login, user storage or external processes.
let excluded = false,
  isolatedStorage = false;
if(release) {
  assert.equal(exeSha256,fs.readFileSync(path.join(process.env.RUNNER_TEMP,"release-test.sha"),"utf8"));
  if(!trial&&!variant) fs.cpSync(path.join(process.env.RUNNER_TEMP,"public-workbench","ui-dist"),output,{recursive:true,force:false,errorOnExist:true});
}
// This manifest never participates in the normal Desktop build.
const spec=JSON.parse(fs.readFileSync(path.join(desktop,"scripts/public-data-check/variant.json"),"utf8"));
const allow=["src/plugins/documents/codeNavigation/useCodeNavigation.ts"];
assert.deepEqual(spec.files.map(f=>f.name),allow);
assert.match(spec.from,/^[a-f0-9]{40}$/);
assert.deepEqual(spec.common.map(f=>f.path),["desktop/src-tauri/src/text_window.rs","desktop/src/plugins/host/filesystem/types.ts"]);
for(const f of spec.common){
  assert.equal(execFileSync("git",["rev-parse","HEAD:"+f.path],{cwd:desktop,encoding:"utf8"}).trim(),f.replacement);
}
const identity={from:spec.from,baseline:spec.baseline,common:spec.common,files:spec.files.map(({name,original,replacement})=>({name,original,replacement}))};
const overrides=new Map();
for(const f of spec.files){
  const id=path.resolve(desktop,f.name);
  const original=execFileSync("git",["rev-parse","HEAD:desktop/"+f.name],{cwd:desktop,encoding:"utf8"}).trim();
  assert.equal(original,f.original);
  const actual=execFileSync("git",["hash-object","--stdin"],{cwd:desktop,input:f.source,encoding:"utf8"}).trim();
  assert.equal(actual,f.replacement);
  assert.notEqual(original,actual);
  overrides.set(id,f);
}
const seen=new Set();
if(!release || (variant&&!trial)){
await build({
  root: scripts,
  configFile: false,
  publicDir: false,
  envFile: false,
  base: "./",
  plugins: [
    {
      name: "private-workbench-only",
      enforce: "pre",
      transform(code,id) {
        const steps=[["FilePreview.tsx","const headerInner = (","headerRender"],["FilePreview.tsx","const chunk = await documents.textWindow(path, navigating ? action","chunkRead"],["FilePreview.tsx","const content = navigating ? completeNavigationText","chunkReady"],["FilePreview.tsx","fullLoaded = true;","fileLoaded"],["javaDefinition.ts","const positions = sourceCoordinates(target.text,current.state.doc);","coordinates"],["javaDefinition.ts","current.dispatch({","startSelect"],["javaDefinition.ts","current.focus();","focusTarget"], ["useCodeNavigation.ts","return receiveLocation(grant, (target) => {","listen"],["MarkdownSourceEditor.tsx","const view = new EditorView({","cmBegin"],["MarkdownSourceEditor.tsx","viewRef.current = view;","cmMounted"],["MarkdownSourceEditor.tsx","onView?.(view);","viewReady"],["MarkdownSourceEditor.tsx","const indent = indentation(options, inferred, tabSize);","prefCheck"],["MarkdownSourceEditor.tsx","view.destroy();","destroy"],["useCodeNavigation.ts","const restored = revealJavaTarget","reveal"],["useCodeNavigation.ts","if (restored) {","selected"],["useCodeNavigation.ts","revealLocation(grant, target);","accepted"],["FilePreview.tsx","const pending = pendingCodeVisit(grant,path);","fileRender"],["FilePreview.tsx","const releaseDocument = documents.editor.retain(path, ownerProject);","fileEffect"]].filter(([file])=>id.replaceAll("\\","/").endsWith("/"+file));
        if(steps.length) {
          for(const [,match,label] of steps) {
            assert.ok(code.includes(match),label);
            code=code.replace(match,'window.navMark?.("'+label+'"); '+match);
          }
          if(id.endsWith('MarkdownSourceEditor.tsx')) code=code.replace('view.destroy();', 'view.destroy(); window.navMark?.("destroyed");');
          return code;
        }
        if(!id.replaceAll("\\","/").endsWith("/@tauri-apps/api/core.js")) return;
        return code.replace(/window\.__TAURI_INTERNALS__\.invoke\((\w+),\s*(\w+),\s*(\w+)\)/g,
          (body,cmd,args)=>"(window.observeIpc ? window.observeIpc("+cmd+","+args+",()=>"+body+") : "+body+")");
      },
      load(id) {
        const override=overrides.get(path.resolve(id));
        if(override){
          assert.ok(!seen.has(override.name));
          seen.add(override.name);
          if(variant) return override.source;
        }
        const name = id.replaceAll("\\", "/");
        if (name.endsWith("/plugins/account/sso/authConfig.ts")) {
          excluded = true;
          return 'export const SSO_ENDPOINT=""; export const SSO_LOGIN_URL="";';
        }
        if (name.endsWith("/plugins/host/storage/storage.ts")) {
          const source = fs.readFileSync(id, "utf8");
          isolatedStorage = source.includes("isTauri()");
          return source.replaceAll("isTauri()", "false");
        }
      },
    },
    react(),
    tailwind(),
  ],
  build: {
    outDir: output,
    emptyOutDir: false,
    minify: false,
    target: "es2022",
    sourcemap: false,
    reportCompressedSize: false,
  },
});
assert.ok(excluded && isolatedStorage);
assert.equal(seen.size,allow.length);
}
function bundleHash() {
  const paths = fs
    .readdirSync(output, { recursive: true })
    .map((p) => p.replaceAll("\\", "/"))
    .sort();
  return sha(
    paths
      .filter((p) => {
        const stat = fs.lstatSync(path.join(output, p));
        assert.ok(stat.isFile() || stat.isDirectory());
        return stat.isFile();
      })
      .map((p) => p + " " + hash(path.join(output, p)))
      .join("\n"),
  );
}
const bundleSha256 = bundleHash();
const pair=path.join(process.env.RUNNER_TEMP,"public-ui.sha");
if(variant) assert.notEqual(bundleSha256,fs.readFileSync(pair,"utf8"));
else if(release) assert.equal(bundleSha256,fs.readFileSync(pair,"utf8"));
else fs.writeFileSync(pair,bundleSha256,{flag:"wx"});
if(variant){
  const control=JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP,"public-release","comparison.json"),"utf8"));
  assert.equal(control.commit,commit);
  assert.equal(control.exeSha256,exeSha256);
  assert.deepEqual(control.failed,[]);
  assert.deepEqual(control.identity,identity);
  assert.equal(control.bundleSha256,fs.readFileSync(pair,"utf8"));
}
console.log("PUBLIC_AB",profile,commit,exeSha256,bundleSha256);
const checks = [], failed = [];
if(trial){
  const prev=JSON.parse(fs.readFileSync(path.join(root,"comparison.json"),"utf8"));
  assert.equal(prev.commit,commit);
  assert.equal(prev.exeSha256,exeSha256);
  assert.equal(prev.bundleSha256,bundleSha256);
  assert.deepEqual(prev.failed,[]);
  assert.deepEqual(prev.checks.map(c=>c.name),["preflight","editor-on","editor-off"]);
}
for (const name of trial?["editor-off"]:["preflight","editor-on","editor-off"]) {
  const previous = new Set(fs.readdirSync(root));
  try {
  execFileSync(
    "pwsh",
    [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      path.join(scripts, "launch.ps1"),
      "-Mode",
      name,
      "-Workspace",
      root,
    ],
    { cwd: root, env:{...process.env,WARM_STATE:trial?.split("-")[0]??""}, stdio: "inherit", timeout: 210000 },
  );
  const [dir, ...extra] = fs
    .readdirSync(root)
    .filter((f) => !previous.has(f) && /^run-[a-f0-9]{32}$/.test(f));
  assert.ok(dir && !extra.length);
  const run = JSON.parse(
    fs.readFileSync(path.join(root, dir, "run.json"), "utf8"),
  );
  assert.equal(run.mode, name);
  assert.equal("run-" + run.id, dir);
  assert.equal(run.after.split(",")[1].trim(), "0");
  assert.equal(run.rc, 0);
  assert.equal(run.runner, "github-hosted");
  assert.equal(typeof run.foreground, "boolean");
  assert.equal(run.sink, 0);
  assert.ok(run.members >= 2);
  // Each row sums the entire tree at one instant. These are absolute samples,
  // not a delta against an editor-off baseline or a memory-budget verdict.
  const samples = fs
    .readFileSync(path.join(root, dir, "pws.csv"), "utf8")
    .trim()
    .split(/\r?\n/);
  let peakBytes = 0;
  let previousMs = 0;
  let maxGapMs = 0;
  let peakMembers = 0;
  let measuredTree = false;
  for (const line of samples) {
    assert.match(line, /^\d+,\d+,\d+$/);
    const [ms, members, bytes] = line.split(",").map(Number);
    assert.ok([ms, members, bytes].every(Number.isSafeInteger));
    assert.ok(ms >= previousMs);
    maxGapMs = Math.max(maxGapMs, ms - previousMs);
    previousMs = ms;
    if (members >= 2 && bytes > 0) measuredTree = true;
    peakMembers = Math.max(peakMembers, members);
    peakBytes = Math.max(peakBytes, bytes);
  }
  assert.ok(measuredTree, "missing tree PWS samples");
  console.log(name, { samples: samples.length, peakMembers, peakBytes, maxGapMs });
  const log = fs.readFileSync(path.join(root, dir, "native.log"), "utf8");
  const marker = {preflight:"preflight-pass","editor-on":"Vue direct passed trusted=", "editor-off":"Rust fields passed trusted=", composer:"empty panel baseline passed trusted="}[name];
  assert.ok(
    log.includes("I1 stage=" + marker) &&
      log.includes("status=Some(true)") &&
      !log.includes("status=Some(false)"),
  );
  if (name !== "preflight")
    assert.ok(fs.statSync(path.join(root, dir, "frame-09.png")).size > 0);
  assert.equal(hash(exe), exeSha256);
  assert.equal(bundleHash(), bundleSha256);
  const frames=[];
  if(trial){
    const events=log.split(/\r?\n/).filter(l=>/^I1 stage=event-frame /.test(l));
    assert.equal(events.length,20);
    const hosts=[];
    for(const l of log.split(/\r?\n/)){
      if(l.startsWith("I1 stage=display-step ")) console.log("STAGES",profile,trial,l);
      const host=l.match(/^AB host=(completion|definition) epoch=(\d+) session=(\d+) lock_us=(\d+) ready_us=(\d+) elapsed_us=(\d+) prior=(\d+) parses=(\d+)$/);
      if(host){
        const [,kind,epoch,session,lock,ready,elapsed,prior,parses]=host;
        hosts.push({kind,epoch,session,lock,ready,elapsed,prior,parses});
      }
      const m=l.match(/^I1 stage=(event-frame|ipc-frame) (\{.*\}) status=None$/);
      if(!m) continue;
      const row=JSON.parse(m[2]);
      assert.ok(["project","session_id"].includes(row.key));
      assert.ok(["completion","definition"].includes(row.kind));
      if(m[1]==="event-frame"){
        const i=frames.length;
        assert.equal(Math.floor(i/4),row.sample);
        assert.equal(i%4<2?"project":"session_id",row.key);
        assert.equal(i%2?"definition":"completion",row.kind);
        frames.push({...row,calls:[]});
      }else{
        const frame=frames.at(-1);
        assert.ok(frame && frame.key===row.key && frame.sample===row.sample && frame.kind===row.kind);
        frame.calls.push(row);
      }
      console.log("PAIR",profile,trial,l);
    }
    assert.equal(frames.length,20);
    assert.equal(hosts.length,20);
    for(const [i,f] of frames.entries()){
      assert.equal(f.kind,hosts[i].kind);
      f.host=hosts[i];
      assert.ok(f.calls.some(c=>c.op===(f.kind==="completion"?"editor":"definition") && Number.isFinite(c.received)));
    }
    assert.ok(log.includes("I1 stage=ipc-frame "), "invoke observation missing");
  }
  checks.push({name,dir,frames,logSha256:sha(log),samples:samples.length,peakMembers,peakBytes,maxGapMs,
    processSha256:hash(path.join(root,dir,"process.csv")),pwsSha256:hash(path.join(root,dir,"pws.csv"))});
  } catch(e){
    const runs=fs.readdirSync(root).filter(d=>!previous.has(d)&&/^run-[a-f0-9]{32}$/.test(d));
    if(name==="preflight" || runs.length!==1 || fs.readFileSync(path.join(root,runs[0],"contained"),"utf8")!==runs[0].slice(4)) throw e;
    assert.equal(hash(exe),exeSha256);
    assert.equal(bundleHash(),bundleSha256);
    console.error(profile,name,e.message); failed.push(name);
  }
}
const receipt=JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP, "workbench-gate", "receipt.json")));
assert.equal(receipt.commit,commit);
assert.equal(receipt.exeSha256,hash(path.join(desktop,"src-tauri/target/ci-tests/desktop-ci-tests.exe")));
if(!release) assert.equal(receipt.exeSha256,exeSha256);
console.log("PUBLIC_AB outcomes",profile,trial,checks.map(c=>c.name),failed);
fs.writeFileSync(path.join(root,trial?trial+".json":"comparison.json"),JSON.stringify({profile,commit,identity,exeSha256,bundleSha256,checks,failed}),{flag:"wx"});
assert.deepEqual(failed,[]);
console.log("Public smoke", {commit, exeSha256, bundleSha256,checks:checks.map(c=>c.name)});
