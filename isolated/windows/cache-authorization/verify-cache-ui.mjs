import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const release=false;
const profile=release?"release":"debug";
assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
assert.equal(process.env.GITHUB_REF,"refs/heads/codex/isolated-cache-kept-e2cf9a34");
assert.equal(process.env.GITHUB_EVENT_NAME,"workflow_dispatch");
assert.equal(process.env.CHECKS_ONLY,"true");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(desktop, "scripts/cache-workbench");
if(!release) fs.cpSync(path.join(desktop, "scripts/workbench-native"), scripts, {recursive: true, force:false, errorOnExist:true});
if(!release) for (const f of ["launch.ps1","app.js","boot.js","TreeProbe.cs","I1V2.cs","receipt.py"]) fs.copyFileSync(path.join(desktop, "scripts/cache-data-check", f),path.join(scripts,f));
assert.ok(process.env.RUNNER_TEMP);
const root = path.join(process.env.RUNNER_TEMP, release?"public-release":"cache-workbench");
const output = path.join(root, "ui-dist");
const compiled = path.join(process.env.RUNNER_TEMP,"cache-test.exe");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hash = (name) => sha(fs.readFileSync(name));
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: desktop,
  encoding: "utf8",
}).trim();
assert.equal(process.platform, "win32");
assert.equal(commit, process.env.CANDIDATE);
fs.mkdirSync(root);
const exe = path.join(root, "desktop-i1.exe");
fs.copyFileSync(compiled, exe, fs.constants.COPYFILE_EXCL);
const exeSha256 = hash(compiled);
assert.equal(hash(exe), exeSha256);

// The isolated host intentionally has no enterprise login, user storage or external processes.
let excluded = false,
  isolatedStorage = false;
{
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
      load(id) {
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
const tmp=process.env.RUNNER_TEMP;
const original=JSON.parse(fs.readFileSync(path.join(tmp,"compiled-identity.json"),"utf8"));
assert.equal(original.commit,commit);
assert.equal(original.exeSha256,hash(path.join(desktop,"src-tauri/target/ci-tests/desktop-ci-tests.exe")));
assert.equal(exeSha256,fs.readFileSync(path.join(tmp,"cache-test.sha"),"utf8"));
assert.notEqual(exeSha256,original.exeSha256);
console.log("CACHE BUILD",commit,"original",original.exeSha256,"additional-cfg-test",exeSha256,"UI",bundleSha256);
const checks=[],issues=[];
let seed;
for(const name of ["preflight","cold","warm","watch","front"]){
  assert.equal(hash(exe),exeSha256);
  assert.equal(bundleHash(),bundleSha256);
  console.log("CACHE starting",name);
  const previous=new Set(fs.readdirSync(root));
  execFileSync("pwsh",["-NoProfile","-NonInteractive","-File",path.join(scripts,"launch.ps1"),"-Mode",name,"-Workspace",root,
      ...(seed?["-Seed",seed]:[])],{cwd:root,stdio:"inherit",timeout:220000});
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

  if(name==="cold")seed=run.id;
  assert.equal(run.seed,seed || run.id);
  assert.equal(run.answered,0);
  assert.equal(run.choice,"none");
  assert.equal(fs.readFileSync(path.join(root,dir,"contained"),"utf8"),run.id);
  const marker=name==="preflight"?"preflight-pass":"CACHE phase "+name+" passed trusted=";
  assert.ok(log.includes("CACHE private root verified") && log.includes("I1 stage="+marker) && log.includes("status=Some(true)") && !log.includes("status=Some(false)"));
  const counters=Array.from(log.matchAll(/I1 stage=CACHE counters (\{.*?\}) status=/g),m=>JSON.parse(m[1]));
  const boundary=log.indexOf("I1 stage="+marker);
  assert.ok(boundary>=0);
  const exitLog=log.slice(boundary);
  assert.equal(exitLog.split("status=Some(true)").length,2);
  assert.ok(!exitLog.includes("CACHE task started")&&!exitLog.includes("CACHE observed "));
  if(name!=="preflight")assert.ok(log.slice(0,boundary).includes("CACHE task started"));
  const shutdown=Array.from(exitLog.matchAll(/I1 stage=CACHE progress (\{.*?\}) status=/g),m=>JSON.parse(m[1]));
  assert.ok(shutdown.every(p=>p.phase==="invalidated" && !p.analyzed && !p.indexed && !p.planned));
  const progress=Array.from(log.slice(0,boundary).matchAll(/I1 stage=CACHE progress (\{.*?\}) status=/g),m=>JSON.parse(m[1]));
  const item={name,progress,shutdown,logSha256:sha(log),peakBytes,peakMembers,maxGapMs,samples:samples.length,counters};
  if(name!=="preflight"){
    assert.ok(fs.statSync(path.join(root,dir,"frame-09.png")).size>0);
    item.receipt=JSON.parse(fs.readFileSync(path.join(root,"run-"+seed,"receipt-"+name),"utf8"));
    const q=progress.find(p=>p.phase==="partial");
    assert.ok(q && q.planned>=266 && q.analyzed===q.planned && q.indexed===q.analyzed);
    assert.ok(progress.every(v=>(["watch","front"].includes(name)?["scanning","indexing","partial","invalidated"]:["scanning","indexing","partial"]).includes(v.phase)&& v.analyzed<=v.planned && v.indexed<=v.analyzed));
    if(name==="cold")assert.ok(progress.some(p=>p.phase==="scanning" || p.phase==="indexing"));
    const obs=Array.from(log.matchAll(/CACHE observed (\{.*?\})/g),m=>JSON.parse(m[1]));
    if(name==="watch"){assert.ok(obs.length>=3);assert.ok(obs.some(v=>v.stats[2]===1&&v.parses[0]===1));assert.ok(log.includes("CACHE watcher confirmed 267")&&log.includes("CACHE watcher confirmed 266"));item.watcher=obs;}else if(name==="front")assert.ok(obs.length>=1);else assert.equal(obs.length,1);
    assert.equal(q.mapperCandidates,item.receipt.mapperCandidates);
    assert.ok(q.mapperCandidates>0);
    if(name!=="front")assert.equal(progress.at(-1).databaseBytes,item.receipt.sqliteBytes);
    item.background=obs[0];
    console.log("BACKGROUND",name,JSON.stringify(item.background),JSON.stringify(q));
    const [h,m,w]=obs[0].stats;
    if(name==="cold")assert.ok(m>=266 && w>=266 && obs[0].parses[0]===266);
    else assert.ok(h>=266 && m===0 && w===0 && obs[0].parses[0]===0);
    assert.ok(log.includes("CACHE background partial ") && !log.includes("I1 stage=FAIL"));
    if(name!=="front"){
      assert.ok(log.includes("CACHE no file opened")&&!log.includes("public source loaded")&&!log.includes("CACHE navigation"));
    }else{
      assert.ok(log.indexOf("CACHE background partial ")<log.indexOf("I1 stage=measure panel "));
      assert.ok(log.includes("CACHE navigation front L52 -> L127"));
      for(const event of ["typed","undo"]){assert.equal(log.split("CACHE unchanged "+event+" ").length,3); for(const round of [1,2])assert.ok(counters.some(c=>c.label===event+"-"+round));}
      assert.equal(Number(log.match(/CACHE final bytes (\d+)/)?.[1]),item.receipt.sqliteBytes);
      for(const label of ["before-settings","settings-open"]){const c=counters.find(c=>c.label===label);assert.ok(c.allowed&&!c.loaded&&!c.persistent&&!c.used);}
      const edits=log.split("CACHE drafts begin")[1].split("CACHE replay begin")[0];
      assert.ok(!edits.includes("CACHE task started")&&!edits.includes("CACHE epoch catalog"));
      const handovers=Array.from(edits.matchAll(/CACHE epoch draft previous=(\d+) current=(\d+)/g),m=>[m[1],m[2]]);
      assert.ok(handovers.length>=4&&handovers.every(([a,b])=>Number(b)>Number(a)));
      const latest=handovers.at(-1)[1];
      assert.ok(Number(latest)>q.catalogEpoch);
      item.handovers=handovers;
      assert.ok(latest&&log.includes("CACHE replay trusted"));
      const replay=log.split("CACHE replay begin")[1].split("CACHE replay L52")[0];
      const confirmed=Array.from(replay.matchAll(/CACHE epoch confirm requested=(\d+) live=(\d+)/g),m=>[m[1],m[2]]);
      assert.ok(confirmed.length>=2&&confirmed.every(([asked,live])=>asked===live&&live===latest));
      item.replay={latest,confirmed};
      assert.ok(log.includes("CACHE replay L52 -> L127"));
      for(const label of ["steady","settled","replayed","pre-close"]){
        const c=counters.find(c=>c.label===label);
        assert.ok(c.allowed&&c.persistent&&c.parses[0]===0&&c.stats[0]>0&&!c.stats[1]&&!c.stats[2]);
      }
    }
  }
  assert.equal(hash(exe),exeSha256);
  assert.equal(bundleHash(),bundleSha256);
  checks.push(item);
  console.log("CACHE results",JSON.stringify(item));
  fs.writeFileSync(path.join(root,name+"-summary.json"),JSON.stringify({commit,original:original.exeSha256,exeSha256,bundleSha256,item}),{flag:"wx"});
}
fs.writeFileSync(path.join(root,"comparison.json"),JSON.stringify({profile,commit,exeSha256,bundleSha256,checks,issues}),{flag:"wx"});
console.log("CACHE complete",checks.length,"issues",issues);
assert.deepEqual(issues,[]);
