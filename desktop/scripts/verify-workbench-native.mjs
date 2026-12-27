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
const root = path.join(desktop, "src-tauri/target/workbench-gate");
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
        if (name.endsWith("/documents/ui/FilePreview.tsx")) {
          return fs.readFileSync(id,"utf8").replace("const [initialVisit] =", 'if(line) document.dispatchEvent(new CustomEvent("nav-measure",{detail:"render pending="+!!pending+" line="+line}));const [initialVisit] =').replace("editor.reveal(line);", '{document.dispatchEvent(new CustomEvent("nav-measure",{detail:"bare reveal line="+line}));editor.reveal(line);}');
        }
        if (name.endsWith("/documents/search/textLocation.ts")) {
          return fs.readFileSync(id,"utf8").replace("return target?.path === path", 'if(target) document.dispatchEvent(new CustomEvent("nav-measure",{detail:"pending matching="+(target.path===path)+" suffix="+target.path.slice(-25)+" other="+path.slice(-25)}));return target?.path === path');
        }
        if (name.endsWith("/documents/ui/javaDefinition.ts")) {
          return fs.readFileSync(id,"utf8").replace("current.focus();", 'current.focus();document.dispatchEvent(new CustomEvent("nav-measure",{detail:"exact "+anchor+".."+head+" selected="+document.getSelection()?.toString().slice(0,20)}));');
        }
        if (name.endsWith("/codeNavigation/useCodeNavigation.ts")) {
          let src = fs.readFileSync(id, "utf8");
          for (const [marker, tag] of [
            ["if (first) choose(first, false, request, !page.complete);", "choose"],
            ["if (!(await confirmed()))", "confirm"],
            ["const snapshot = await readSmallSnapshot", "read"],
            ["await visit(target, stillValid", "visit"],
            ["present(target, valid, () =>", "present"],
            ["revealLocation(grant, target);", "accepted"],
          ]) {
            src = src.replace(marker, 'document.dispatchEvent(new CustomEvent("nav-measure",{detail:"' + tag + '"}));' + marker);
          }
          return src;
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
for (const name of ["preflight", "editor-off", "editor-on", "composer"]) {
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
  assert.equal(run.rc, 0);
  assert.equal(run.runner, "github-hosted");
  assert.equal(typeof run.foreground, "boolean");
  assert.equal(run.sink, 0);
  assert.ok(run.members >= 2);
  const log = fs.readFileSync(path.join(root, dir, "native.log"), "utf8");
  const marker =
    name === "preflight"
      ? "preflight-pass"
      : name === "composer"
        ? "composer passed counts=1,0,1"
        : name + " passed trusted=";
  assert.ok(
    log.includes("I1 stage=" + marker) &&
      log.includes("status=Some(true)") &&
      !log.includes("status=Some(false)"),
  );
  if (name !== "preflight")
    assert.ok(fs.statSync(path.join(root, dir, "frame-09.png")).size > 0);
  if (name === "editor-on") {
    assert.ok(log.includes("I1 stage=center passed direct candidate history wheel clean"));
    for (const n of [14, 17, 18, 20]) {
      assert.ok(fs.statSync(path.join(root, dir, "frame-" + n + ".png")).size > 0);
    }
  }
  assert.equal(hash(exe), exeSha256);
  assert.equal(bundleHash(), bundleSha256);
  checks.push({ name, status: "passed", logSha256: sha(log) });
}
fs.writeFileSync(
  path.join(root, "receipt.json"),
  JSON.stringify(
    { status: "passed", commit, exeSha256, bundleSha256, checks },
    null,
    2,
  ),
  { flag: "wx" },
);
