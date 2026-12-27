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
assert.equal(process.env.GITHUB_REF,"refs/heads/codex/web-resident-check-1ff2358d");
assert.equal(process.env.GITHUB_EVENT_NAME,"workflow_dispatch");
assert.equal(process.env.CHECKS_ONLY,"true");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(desktop, "scripts/final-probe");
if(!release) fs.cpSync(path.join(desktop, "scripts/workbench-native"), scripts, {recursive: true, force:false, errorOnExist:true});
if(!release) for (const f of ["launch.ps1","app.js","TreeProbe.cs"]) fs.copyFileSync(path.join(desktop, "scripts/public-data-check", f),path.join(scripts,f));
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
let instrumented=0;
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
        if (name.endsWith("/plugins/host/adapters/invoke.ts")) {
          instrumented++;
          const body=fs.readFileSync(id,"utf8");
          const begin="    const result = await (options !== undefined", end="    const metadata =";
          assert.equal(body.split(begin).length,2);assert.equal(body.split(end).length,2);
          // Test bundle only. No data, calls or callbacks are substituted.
          return body.replace(begin,
            '    const observed=command==="code_navigation"?globalThis.__aawIsolatedDefinitionProbe?.(args?.input?.op,args?.input?.includeCandidates===true):null;\n'+begin)
            .replace(end,
            '    if(observed)observed(result?.path?"direct":result?.items?"candidates":"empty",result?.range?.start?.line,result?.range?.start?.character,result?.range?.end?.character,result?.path?.replaceAll("\\\\","/").endsWith("/src/api/system/user.js")===true);\n'+end);
        }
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
assert.ok(excluded && isolatedStorage);assert.equal(instrumented,1);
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

assert.equal(execFileSync("git",["-C","../.probe","rev-parse","HEAD"],{cwd:desktop,encoding:"utf8"}).trim(),process.env.GITHUB_SHA);
const certified=JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP,"workbench-summary.json"),"utf8"));
const originalReceipt=JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP,"workbench-gate","receipt.json"),"utf8"));
assert.equal(commit,"1ff2358d70aa71390bb89dd9f5664590e44b0a57");
assert.equal(certified.commit,commit);
assert.equal(originalReceipt.commit,commit);
assert.equal(certified.exeSha256,exeSha256);
assert.equal(originalReceipt.exeSha256,exeSha256);
assert.equal(hash(exe),exeSha256);
console.log("Paired candidate and original workbench SHA256",commit,exeSha256);
const navigation=["first","second","third","references","forward","reverse"];
const scope=["atomic","cancel","stale","revoke","literal","interpolation","shadow","sibling","free-sibling"];
const roles=[...navigation,"mall",...scope];
const measurements=[];
const parent=root, masterExe=exe, masterUI=output;
for(const scenario of ["preflight", ...roles]){
  const name=scenario==="preflight"?"preflight":scenario==="atomic"?"editor-on":(navigation.includes(scenario)||scenario==="mall")?"editor-off":"composer";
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
  const marker = name==="preflight"?"preflight-pass":scenario==="mall"?"Mall verified trusted=":scenario==="atomic"?"Vue atomic save passed trusted=":"Vue verified "+scenario+" trusted=";
  if(["first","second","third"].includes(scenario)){
    const records=[...log.matchAll(/I1 stage=WEB_TIMING (\{.*?\}) status=/g)].map(m=>JSON.parse(m[1]));
    assert.deepEqual(records.map(s=>s.round),["first",...Array(7).fill("repeat")]);
    for(const s of records){
      assert.equal(s.scenario,scenario);
      assert.equal(s.kind,"direct");
      assert.deepEqual(s.native,[4,16,24]);
      assert.ok(s.listed && s.correct && s.visible>0 && s.stable>=s.visible && s.invoke>0 && s.afterInvoke>=0);
    }
    measurements.push(...records);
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
fs.writeFileSync(path.join(root,"comparison.json"),JSON.stringify({profile,commit,exeSha256,bundleSha256,checks,failed,measurements}),{flag:"wx"});
assert.deepEqual(failed,[]);assert.equal(measurements.length,24);
console.log("Public smoke", {commit, exeSha256, bundleSha256, checks});
