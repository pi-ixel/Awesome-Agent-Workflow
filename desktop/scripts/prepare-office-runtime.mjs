import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const runtime = fileURLToPath(new URL("../office-runtime/", import.meta.url));
const bin = new URL(
  `../office-runtime/node_modules/node/bin/node${process.platform === "win32" ? ".exe" : ""}`,
  import.meta.url,
);
const lockfile = new URL(
  "../office-runtime/package-lock.json",
  import.meta.url,
);
const installed = new URL(
  "../office-runtime/node_modules/.aaw-lock-hash",
  import.meta.url,
);
const version = createHash("sha256")
  .update(readFileSync(lockfile))
  .digest("hex");
if (
  process.argv.includes("--clean") ||
  !existsSync(bin) ||
  !existsSync(installed) ||
  readFileSync(installed, "utf8") !== version
) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(
    npm,
    ["ci", "--omit=dev", "--no-audit", "--no-fund"],
    {
      cwd: runtime,
      stdio: "inherit",
      shell: process.platform === "win32",
    },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
  writeFileSync(installed, version);
}
if (!existsSync(bin)) throw new Error("未找到 Office 转换运行时");
