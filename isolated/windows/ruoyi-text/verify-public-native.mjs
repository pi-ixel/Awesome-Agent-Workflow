import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

assert.equal(process.argv.length,2);
const release=false;
const profile=release?"release":"debug";
assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
assert.equal(process.env.GITHUB_REF,"refs/heads/codex/isolated-ruoyi-text-ff40e360");
assert.equal(process.env.GITHUB_EVENT_NAME,"workflow_dispatch");
assert.equal(process.env.CHECKS_ONLY,"true");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(desktop, "scripts/public-workbench");
if(!release) fs.cpSync(path.join(desktop, "scripts/workbench-native"), scripts, {recursive: true, force:false, errorOnExist:true});
if(!release) for (const f of ["launch.ps1","app.js","TreeProbe.cs","truth.json"]) fs.copyFileSync(path.join(desktop, "scripts/public-data-check", f),path.join(scripts,f));
assert.ok(process.env.RUNNER_TEMP);
const root = path.join(process.env.RUNNER_TEMP, release?"public-release":"public-workbench");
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
fs.mkdirSync(root);
const exe = path.join(root, "desktop-i1.exe");
fs.copyFileSync(compiled, exe, fs.constants.COPYFILE_EXCL);
const exeSha256 = hash(compiled);
assert.equal(hash(exe), exeSha256);

// The isolated host intentionally has no enterprise login, user storage or external processes.
let excluded = false,
  isolatedStorage = false;
if(release) {
  assert.equal(exeSha256,fs.readFileSync(path.join(process.env.RUNNER_TEMP,"release-test.sha"),"utf8"));
  fs.cpSync(path.join(process.env.RUNNER_TEMP,"public-workbench","ui-dist"),output,{recursive:true,force:false,errorOnExist:true});
} else {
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
function bundleHash(output) {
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
const bundleSha256 = bundleHash(output);
const pair=path.join(process.env.RUNNER_TEMP,"public-ui.sha");
if(release) assert.equal(bundleSha256,fs.readFileSync(pair,"utf8"));
else fs.writeFileSync(pair,bundleSha256,{flag:"wx"});
console.log("PUBLIC_AB",profile,commit,exeSha256,bundleSha256);
const checks = [], failed = [];
console.log("Runtime", process.version, "CPU and OS");
execFileSync("pwsh",["-NoProfile","-Command",'Get-CimInstance Win32_OperatingSystem|Select-Object Caption,Version,FreePhysicalMemory|Format-List; Get-CimInstance Win32_Processor|Select-Object Name,NumberOfLogicalProcessors|Format-List; Get-ChildItem "${env:ProgramFiles(x86)}/Microsoft/EdgeWebView/Application" -Directory|Select-Object Name|Format-List'],{stdio:"inherit"});

assert.equal(exeSha256,process.env.EXPECTED_BUILT_EXE);
const approved=JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP,"workbench-summary.json")));
assert.equal(approved.commit,commit);
assert.equal(approved.exeSha256,exeSha256);
const truth=JSON.parse(fs.readFileSync(path.join(scripts,"truth.json"),"utf8"));
const count=Object.keys(truth).length;
assert.ok(count>256);
const truthSha=hash(path.join(scripts,"truth.json"));
const sourceSha=hash(path.join(process.env.RUNNER_TEMP,"RuoYi-Vue.json"));
assert.equal(process.env.PROBE_SET,"text");
let timings;
const parent=root, masterExe=exe, masterUI=output;
for(const scenario of ["preflight","text"]){
  const name=scenario==="preflight"?"preflight":"editor-on";
  const root=path.join(parent,scenario);
  fs.mkdirSync(root);
  const exe=path.join(root,"desktop-i1.exe");
  fs.copyFileSync(masterExe,exe,fs.constants.COPYFILE_EXCL);
  const output=path.join(root,"ui-dist");
  fs.cpSync(masterUI,output,{recursive:true,force:false,errorOnExist:true});
  assert.equal(hash(exe),exeSha256);
  assert.equal(bundleHash(output),bundleSha256);
  console.log("CASE",scenario,name);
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
    { cwd: root, stdio: "inherit", timeout: 210000 },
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
  const marker = name==="preflight"?"preflight-pass":"ruoyi revoke passed trusted=";
  if(name==="editor-on"){
    const samplesUs=log.split(/\r?\n/).filter(l=>l.includes("I1 stage=ruoyi-hit ")).map((line,i)=>{
      const m=/I1 stage=ruoyi-hit (\d+) (\d+) status=None$/.exec(line);
      assert.ok(m&&Number(m[1])===i&&Number.isSafeInteger(Number(m[2]))&&Number(m[2])>0);return Number(m[2]);
    });
    assert.equal(samplesUs.length,21);
    for(const i of [0,20])assert.ok(log.includes("I1 stage=ruoyi-pages "+i+" "+Array.from({length:Math.ceil(count/128)},(_,p)=>Math.min(128,count-p*128)).join("+")+" count="+count+" status=None"));
    assert.ok(log.includes("I1 stage=ruoyi cancel reopen passed status=None"));
    const warm=samplesUs.slice(1).sort((a,b)=>a-b);
    timings={samplesUs,firstUs:samplesUs[0],warmP95Us:warm[18],peakBytes,maxGapMs};
    console.log("RuoYi text results",JSON.stringify(timings));
  }
  assert.ok(
    log.includes("I1 stage=" + marker) &&
      log.includes("status=Some(true)") &&
      !log.includes("status=Some(false)"),
  );
  if (name !== "preflight")
    assert.ok(fs.statSync(path.join(root, dir, "frame-09.png")).size > 0);
  assert.equal(hash(exe), exeSha256);
  assert.equal(bundleHash(output), bundleSha256);
  checks.push({scenario,name, logSha256: sha(log)});
  } catch(e){
    const runs=fs.readdirSync(root).filter(d=>!previous.has(d)&&/^run-[a-f0-9]{32}$/.test(d));
    if(name==="preflight" || runs.length!==1 || fs.readFileSync(path.join(root,runs[0],"contained"),"utf8")!==runs[0].slice(4)) throw e;
    assert.equal(hash(exe),exeSha256);
    assert.equal(bundleHash(output),bundleSha256);
    console.error(profile,scenario,e.message); failed.push(scenario);
  }
}
const receipt=JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP, "workbench-gate", "receipt.json")));
assert.equal(receipt.commit,commit);
assert.equal(receipt.exeSha256,hash(path.join(desktop,"src-tauri/target/ci-tests/desktop-ci-tests.exe")));
if(!release) assert.equal(receipt.exeSha256,exeSha256);
console.log("PUBLIC_AB outcomes",profile,checks,failed);
fs.writeFileSync(path.join(root,"comparison.json"),JSON.stringify({profile,commit,exeSha256,bundleSha256,checks,failed,count,truthSha,sourceSha,timings,dispatch:process.env.GITHUB_SHA}),{flag:"wx"});
assert.deepEqual(failed,[]);
assert.ok(timings.warmP95Us<=300000,"warm search P95 >300 ms");
console.log("Public smoke", {commit, exeSha256, bundleSha256, checks});
