import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const ciRelease = process.env.AAW_DESKTOP_CI_RELEASE === "true";
const workflowArgs = ["scripts/build-workflow-service.mjs"];
const sidecarEnv = { ...process.env };
if (ciRelease) {
  workflowArgs.push("--locked");
  if (process.env.AAW_WORKFLOW_CACHE_HIT === "true") {
    workflowArgs.push("--cached-release");
  }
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

const results = await Promise.allSettled([
  run(process.execPath, workflowArgs, { env: sidecarEnv }),
  run(process.execPath, ["scripts/build-presentation.mjs"], { env: sidecarEnv }),
  run("npm run ops:fetch", [], { shell: true }),
  run("npm run agent-browser:fetch", [], { shell: true }),
  ciRelease
    ? run(process.execPath, ["node_modules/vite/bin/vite.js", "build"])
    : run("npm run build", [], { shell: true }),
]);
for (const result of results) {
  if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
}
