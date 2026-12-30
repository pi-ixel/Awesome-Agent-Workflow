import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const ciRelease = process.env.AAW_DESKTOP_CI_RELEASE === "true";
const isWarmup = ciRelease && process.argv.includes("--sidecars-only");
const hasWorkflow = ciRelease && process.env.AAW_WORKFLOW_CACHE_HIT === "true";
const hasSlides = ciRelease && process.env.AAW_SLIDES_CACHE_HIT === "true";
const hasOps = ciRelease && process.env.AAW_OPS_CACHE_HIT === "true";
const workflowArgs = ["scripts/build-workflow-service.mjs"];
const opsArgs = ["scripts/fetch-ops-sidecar.mjs"];
const sidecarEnv = { ...process.env };
if (ciRelease) {
  workflowArgs.push("--locked");
  if (hasWorkflow) workflowArgs.push("--cached-release");
  // 只有精确命中时才允许复用，fetch 脚本还会核对清单、补丁和二进制摘要。
  if (!hasOps) opsArgs.push("--force");
  // Rust sidecar 各自使用自己的 release 配置。
  for (const name of Object.keys(sidecarEnv)) {
    if (name.startsWith("CARGO_PROFILE_RELEASE_")) delete sidecarEnv[name];
  }
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(`${command} ${args.join(" ")} 失败（${signal ?? code}）`),
        );
    });
  });
}

// prettier-ignore
const buildSlides = () =>
  run(process.execPath, ["scripts/build-presentation.mjs"], { env: sidecarEnv });

async function prepareSlides() {
  if (!ciRelease) return buildSlides();
  const root = new URL("../prototypes/presentation/", import.meta.url);
  // 摘要保留在 dist 外，避免被打进安装包。
  const receipt = new URL(".release.sha256", root);
  const binary = process.platform === "win32" ? "aaw-slides.exe" : "aaw-slides";
  async function digest() {
    const bytes = await readFile(new URL(`dist/${binary}`, root));
    if (!bytes.length) throw new Error("PPTX 编辑器可执行文件为空");
    return createHash("sha256").update(bytes).digest("hex");
  }
  if (hasSlides) {
    if ((await readFile(receipt, "utf8")) !== (await digest()))
      throw new Error("PPTX 编辑器缓存摘要不匹配");
    console.log("复用已校验的 PPTX 编辑器二进制缓存");
    return;
  }
  await buildSlides();
  await writeFile(receipt, await digest());
}

// 缓存预热和正式构建都用同一套工作流体积优化，避免默认 release 配置放大安装包。
const workflowEnv = ciRelease
  ? {
      ...sidecarEnv,
      CARGO_PROFILE_RELEASE_OPT_LEVEL: "z",
      CARGO_PROFILE_RELEASE_STRIP: "symbols",
    }
  : sidecarEnv;
const tasks = [];
if (!isWarmup || !hasWorkflow)
  tasks.push(run(process.execPath, workflowArgs, { env: workflowEnv }));
if (!isWarmup || !hasSlides) tasks.push(prepareSlides());
if (!isWarmup || !hasOps) tasks.push(run(process.execPath, opsArgs));
tasks.push(run(process.execPath, ["scripts/fetch-agent-browser.mjs"]));
if (!isWarmup) {
  tasks.push(
    ciRelease
      ? run(process.execPath, ["node_modules/vite/bin/vite.js", "build"])
      : run("npm run build", [], { shell: true }),
  );
}
const results = await Promise.allSettled(tasks);
for (const result of results) {
  if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
}
