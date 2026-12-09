import { spawnSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const crate = fileURLToPath(
  new URL("../prototypes/presentation/", import.meta.url),
);
const profile = process.argv.includes("--debug") ? "debug" : "release";
const target = process.env.CARGO_TARGET_DIR
  ? resolve(process.env.CARGO_TARGET_DIR)
  : join(crate, "target");
const binary = process.platform === "win32" ? "aaw-slides.exe" : "aaw-slides";
const build = spawnSync(
  "cargo",
  ["build", "--locked", ...(profile === "release" ? ["--release"] : [])],
  {
    cwd: crate,
    env: { ...process.env, CARGO_TARGET_DIR: target },
    stdio: "inherit",
  },
);
if (build.error) throw build.error;
if (build.status !== 0)
  throw new Error(`PPTX 编辑器构建失败（${build.status ?? build.signal}）`);
const staged =
  profile === "debug"
    ? join(crate, "target", "desktop-dist")
    : join(crate, "dist");
await mkdir(join(crate, "dist"), { recursive: true });
await mkdir(staged, { recursive: true });
await copyFile(join(target, profile, binary), join(staged, binary));
