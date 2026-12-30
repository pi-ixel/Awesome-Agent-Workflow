import { workbenchChecks } from "./workbench-groups.mjs";
import { textHitTiming, requireTextHits } from "./workbench-text-results.mjs";
import { searchTiming, searchSamples } from "./workbench-search-timing.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(desktop, "scripts/workbench-native");
assert.ok(process.env.RUNNER_TEMP);
const root = path.join(process.env.RUNNER_TEMP, "workbench-gate");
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
const checks = [];
// Acquire only public fixture text in the CI driver, outside the offline app.
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
const url = "https://raw.githubusercontent.com/yangzongzhuan/RuoYi-Vue/e7e155063cfd8d6993625835b5bd3910260cc981/ruoyi-system/src/main/java/com/ruoyi/system/service/impl/SysUserServiceImpl.java";
async function publicSource() {
  for (let attempt = 1; ; attempt++) {
    try {
      const source = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error" });
      assert.equal(source.status, 200);
      return Buffer.from(await source.arrayBuffer());
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
    }
  }
}
const modes = workbenchChecks(process.env.WORKBENCH_GROUP);
if (modes.includes("composer")) {
  const bytes = await publicSource();
  assert.equal(sha(bytes), "10942fb571901910a281c2bf0f33faa892c2c9be3c144de542ae0aa05ac24390");
  fs.writeFileSync(path.join(root, "SysUserServiceImpl.java"), bytes, { flag: "wx" });
}
let projectSearch, globalSearch, textHits;
let seed;
for (const name of modes) {
  const started = Date.now();
  const reopen = name.startsWith("reopen-");
  if (reopen) assert.match(seed, /^[0-9a-f]{32}$/);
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
      ...(reopen ? ["-Seed", seed] : []),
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
  if (reopen) {
    assert.equal(run.seed, seed);
    assert.notEqual(run.id, seed);
  }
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
  if (name === "composer") assert.ok(log.includes("I1 stage=RuoYi saved V then V+1 recovery cleared"));
  if (name === "editor-on") {
    textHits = textHitTiming(log);
    console.log("Trusted text result microseconds", JSON.stringify(textHits));
    const values = searchSamples(log, "project");
    console.log("Trusted Ctrl+Shift+F microseconds", JSON.stringify(values));
    projectSearch = searchTiming(values, "Ctrl+Shift+F");
    const globalValues = searchSamples(log, "global");
    console.log("Trusted double Shift microseconds", JSON.stringify(globalValues));
    globalSearch = searchTiming(globalValues, "double Shift");
  }
  const marker =
    name === "preflight"
      ? "preflight-pass"
      : name === "composer"
        ? "composer passed counts=1,0,1,0,0,1,0 trusted RuoYi drop"
        : name + " passed trusted=";
  assert.ok(
    log.includes("I1 stage=" + marker) &&
      log.includes("status=Some(true)") &&
      !log.includes("status=Some(false)"),
  );
  if (name !== "preflight")
    assert.ok(fs.statSync(path.join(root, dir, "frame-09.png")).size > 0);
  if (reopen) {
    assert.ok(log.includes("I1 stage=" + name + " restored setting"));
    assert.ok(fs.statSync(path.join(root, dir, "frame-10.png")).size > 0);
  }
  if (name === "editor-off" || name === "editor-on") {
    assert.ok(log.includes("I1 stage=multi input undo passed " + name));
    assert.ok(log.includes("I1 stage=selection visible " + name));
    for (const n of [27, 28]) {
      assert.ok(fs.statSync(path.join(root, dir, "frame-" + n + ".png")).size > 0);
    }
  }
  if (name === "editor-off") {
    let previous = -1;
    for (const step of [
      "code checked false authorized=false",
      "tree-only double Shift focused, Ctrl+Shift+F disabled notice",
      "editor-off saved before enabling navigation",
      "center code checked true authorized=true",
      "center passed same EOF clean",
      "Java quick fix undo partial format retained",
      "code on off edit undo on jump passed",
      "conflict cancel reload disjoint save passed",
      "shortcut conflict replaced old inactive new multi undo passed",
      marker,
    ]) {
      const at = log.indexOf("I1 stage=" + step);
      assert.ok(at > previous, "missing or out-of-order " + step);
      previous = at;
    }
    for (const n of [14, 17, 18, 20, 21, 22, 23, 24, 25, 26, 29, 30, 31, 32]) {
      assert.ok(fs.statSync(path.join(root, dir, "frame-" + n + ".png")).size > 0);
    }
  }
  if (name === "editor-on") {
    assert.ok(log.includes("I1 stage=tree-only double Shift focused, Ctrl+Shift+F focused"));
    assert.ok(log.includes("I1 stage=center passed direct candidate history wheel clean"));
    assert.ok(log.includes("I1 stage=Alt+6 project groups filtered F4 Peer passed"));
    assert.ok(log.includes("I1 stage=double Shift and project search preview focus restored"));
    assert.ok(log.includes("I1 stage=project search 128+128+4 wheel restore back passed"));
    assert.ok(log.includes("I1 stage=Java member signature hover import undo passed"));
    for (const n of [14, 17, 18, 20, 21, 22, 23, 24, 25, 26, 29, 30, 31, 32]) {
      assert.ok(fs.statSync(path.join(root, dir, "frame-" + n + ".png")).size > 0);
    }
  }
  assert.equal(hash(exe), exeSha256);
  assert.equal(bundleHash(), bundleSha256);
  console.log("Verified", name, Date.now() - started, "ms");
  if (name === "editor-off") seed = run.id;
  checks.push({ name, status: "passed", logSha256: sha(log) });
}
if (modes.includes("editor-on")) requireTextHits(textHits);
fs.writeFileSync(
  path.join(root, "receipt.json"),
  JSON.stringify(
    { status: "passed", commit, exeSha256, bundleSha256, checks, projectSearch, globalSearch, textHits },
    null,
    2,
  ),
  { flag: "wx" },
);
