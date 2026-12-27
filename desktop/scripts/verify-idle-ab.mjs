import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

for (const [key,value] of Object.entries({
  RUNNER_ENVIRONMENT:"github-hosted", GITHUB_ACTIONS:"true", CHECKS_ONLY:"true",
  AAW_IDLE_AB:"true", GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_REF:"refs/heads/codex/desktop-unused-ab-992",
})) assert.equal(process.env[key],value);
const desktop = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(desktop, "scripts/public-workbench");
fs.cpSync(path.join(desktop, "scripts/workbench-native"), scripts, {recursive: true, force:false, errorOnExist:true});
for (const f of ["launch.ps1","app.js"]) fs.copyFileSync(path.join(desktop, "scripts/idle-ab", f),path.join(scripts,f));
assert.ok(process.env.RUNNER_TEMP);
const root = path.join(process.env.RUNNER_TEMP, "public-workbench");
const output = path.join(root, "ui-dist");
const compiled = path.join(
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
fs.mkdirSync(root);
const exe = path.join(root, "desktop-i1.exe");
fs.copyFileSync(compiled, exe, fs.constants.COPYFILE_EXCL);
const exeSha256 = hash(compiled);
assert.equal(hash(exe), exeSha256);

// The isolated host intentionally has no enterprise login, user storage or external processes.
let excluded = false,
  isolatedStorage = false;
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
const original = JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP,"workbench-summary.json"),"utf8"));
assert.equal(original.commit,commit);
assert.equal(original.exeSha256,exeSha256);
assert.deepEqual(original.checks.map(c=>c.name).sort(),["composer","editor-off","editor-on","preflight","reopen-off","reopen-on"]);
assert.ok(original.checks.every(c=>c.status==="passed"));
const checks = [];
const results = [];
console.log("Runtime", process.version, "CPU and OS");
execFileSync("pwsh",["-NoProfile","-Command",'Get-CimInstance Win32_OperatingSystem|Select-Object Caption,Version,FreePhysicalMemory|Format-List; Get-CimInstance Win32_Processor|Select-Object Name,NumberOfLogicalProcessors|Format-List; Get-ChildItem "${env:ProgramFiles(x86)}/Microsoft/EdgeWebView/Application" -Directory|Select-Object Name|Format-List'],{stdio:"inherit"});
for (const name of ["preflight","editor-off","editor-on"]) {
  const previous = new Set(fs.readdirSync(root));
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
    { cwd: root, stdio: "inherit", timeout: name==="preflight" ? 210000 : 2110000 },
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
  if (name !== "preflight") {
    assert.match(log, /I1 stage=visible service file, tree items=[1-9][0-9]*/);
    assert.match(log, /I1 stage=measure expanded [0-9]+ /);
    const coldMs = Number(log.match(/I1 stage=measure cold ([0-9]+) /)?.[1]);
    assert.ok(coldMs >= 34995 && coldMs < 35300, "missing or mistimed delayed action");
    assert.ok(!log.includes("trusted click tree ISysUserService.java") && !log.includes("public source loaded"));
    assert.ok(log.includes("code checked "+(name==="editor-on")+" authorized="+(name==="editor-on")));
    const marks = fs.readFileSync(path.join(root,dir,"phases.csv"),"utf8").trim().split(/\r?\n/).map(l=>l.split(","));
    const read = label => {
      const matched = marks.filter(m=>m[0]===name && m[2]===label);
      assert.equal(matched.length,1);
      return [Number(matched[0][1]),Number(matched[0][3])];
    };
    const [a,jsA]=read("idle-start"), [b,jsB]=read("idle-end");
    for(const duration of [b-a,jsB-jsA]) assert.ok(duration>=1800000 && duration<=1815000, "invalid elapsed time");
    const t0=a+500, t1=t0+1800000;
    assert.ok(t1<=b);
    const window=samples.map(l=>l.split(",").map(Number)).filter(([ms])=>ms>=t0&&ms<t1);
    let last=t0, gap=0;
    for(const [ms,n,pws] of window){
      assert.ok(n>=2 && pws>0 && ms>=last);
      gap=Math.max(gap,ms-last); last=ms;
    }
    gap=Math.max(gap,t1-last);
    assert.ok(gap<=250,"sampling gap >250ms");
    const summary = window => {
      const v=window.map(row=>row[2]).sort((a,b)=>a-b);
      assert.ok(v.length);
      return {count:v.length,median:v[Math.floor(v.length/2)],peak:v.at(-1)};
    };
    const minutes=Array.from({length:30},(_,i)=>summary(window.filter(([t])=>Math.floor((t-t0)/60000)===i)));
    const stat={name,t0,t1,gap,...summary(window)};
    console.log("Idle",stat);
    console.log("Idle validated",name,"nonzero",window.length,"maxGapMs",gap,"members",run.members,"sink",run.sink,"rc",run.rc);
    for(const [index,m] of minutes.entries()) console.log("Idle minute",name,index+1,m.count,m.median,m.peak);
    fs.writeFileSync(path.join(root,dir,"minutes.csv"),"mode,minute,count,medianBytes,peakBytes\n"+minutes.map((v,i)=>[name,i+1,v.count,v.median,v.peak].join(",")).join("\n")+"\n",{flag:"wx"});
    results.push(stat);
  }
  const marker = {preflight:"preflight-pass","editor-on":"editor-on unused tree passed trusted=", "editor-off":"editor-off unused tree passed trusted="}[name];
  assert.ok(
    log.includes("I1 stage=" + marker) &&
      log.includes("status=Some(true)") &&
      !log.includes("status=Some(false)"),
  );
  if (name !== "preflight")
    assert.ok(fs.statSync(path.join(root, dir, "frame-09.png")).size > 0);
  assert.equal(hash(exe), exeSha256);
  assert.equal(bundleHash(), bundleSha256);
  fs.writeFileSync(path.join(root,dir,"receipt.csv"),"commit,exe,bundle,profile,mode,log,exit,sink\n"+[commit,exeSha256,bundleSha256,run.id,name,sha(log),run.rc,run.sink].join(",")+"\n",{flag:"wx"});
  checks.push({name, id:run.id, logSha256: sha(log)});
}
assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP, "workbench-gate", "receipt.json"))).exeSha256, exeSha256);
console.log("Public smoke", {commit, exeSha256, bundleSha256, checks});
assert.equal(new Set(checks.map(c=>c.id)).size,3);
console.log("AB private working set bytes", {medianDifference:results[1].median-results[0].median, peakDifference:results[1].peak-results[0].peak});
