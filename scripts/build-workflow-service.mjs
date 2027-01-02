/**
 * 构建并暂存 Rust 工作流服务（services/workflow-engine 的 sidecar）。
 *
 * - 默认 release（`npm run workflow:build`，也是打包时的工作流服务构建入口）；
 * - `--debug` 走 debug profile（`npm run workflow:build:debug`，dev 迭代快）；
 * - 产物统一暂存到 services/workflow-engine/dist/workflow_service(.exe)——tauri
 *   bundle 的 resources 指向这个稳定路径，target/ 目录不直接进包。
 *   预置工作流（workflows/）和独立的问题池 MCP 与可执行文件一同暂存。
 */
import { spawnSync } from "node:child_process";
import { chmod, copyFile, cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const crate = join(root, "services/workflow-engine");
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(crate, "target");
const debug = process.argv.includes("--debug");
const cachedRelease = !debug && process.argv.includes("--cached-release");
const exeName = process.platform === "win32" ? "workflow_service.exe" : "workflow_service";

const profile = debug ? "debug" : "release";
if (!["win32", "linux"].includes(process.platform)) throw new Error(`当前平台尚未提供 question-tracker 可执行文件：${process.platform}`);
const targetProfile = join(targetDir, profile);
const stagedDir = join(crate, "dist");
const stagedExecutable = join(stagedDir, exeName);
if (cachedRelease) {
  const cachedFile = await stat(stagedExecutable);
  if (!cachedFile.isFile() || cachedFile.size === 0) {
    throw new Error("工作流服务缓存不含可执行文件");
  }
  console.log("复用工作流服务二进制缓存");
} else {
  const args = ["build", `--profile=${debug ? "dev" : "release"}`, "--manifest-path", join(crate, "Cargo.toml"), "--bin", "workflow_service"];
  // Schedule the sidecar and integration test targets together on CI.
  // The subsequent cargo test still runs the suites and doctests.
  const ciTests = debug && process.env.GITHUB_ACTIONS === "true";
  if (ciTests) args.push("--tests");
  if (ciTests || process.argv.includes("--locked")) args.push("--locked");
  const built = spawnSync("cargo", args, { stdio: "inherit" });
  if (built.error) throw built.error;
  if (built.status !== 0) throw new Error(`cargo build 失败（exit ${built.status}）`);
  await mkdir(stagedDir, { recursive: true });
  await copyFile(join(targetProfile, exeName), stagedExecutable);
}
// The question tracker remains a separate MCP executable owned by the run.
const trackerSource = join(root, "services", "question-tracker", "bin", process.platform === "win32" ? "windows" : "linux", process.platform === "win32" ? "mcp_server.exe" : "mcp_server");
const trackerName = process.platform === "win32" ? "question-tracker.exe" : "question-tracker";
async function copyTrackerIfChanged(destination) {
  const digest = (content) => createHash("sha256").update(content).digest("hex");
  const sourceHash = digest(await readFile(trackerSource));
  const currentHash = await readFile(destination).then(digest).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (currentHash !== sourceHash) await copyFile(trackerSource, destination);
  // 跨平台检出和解压可能丢失源文件的执行位，命中缓存也要保证子进程可启动。
  if (process.platform === "linux") await chmod(destination, 0o755);
}
// 预置工作流（workflows/<id>/ 源码目录）随可执行文件暂存：服务从可执行文件旁的
// workflows/ 读取。先清掉旧的暂存，删掉的预置不会残留。
for (const target of cachedRelease ? [stagedDir] : [stagedDir, targetProfile]) {
  await copyTrackerIfChanged(join(target, trackerName));
  const presets = join(target, "workflows");
  await rm(presets, { recursive: true, force: true });
  await cp(join(crate, "workflows"), presets, { recursive: true });
}
const sizeMb = ((await stat(stagedExecutable)).size / 1024 / 1024).toFixed(1);
console.log(`workflow_service 已暂存到 dist/（${sizeMb} MB，${profile}）`);
