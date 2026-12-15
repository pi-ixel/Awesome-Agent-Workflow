import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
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
const source = join(target, profile, binary);
// 保留独立 CLI 和已有开发工具的固定入口。
await copyFile(source, join(staged, binary));
if (profile === "debug" && process.platform === "win32") {
  // 原生窗口和对应 Agent 使用同一不可变版本，避免每次打开都在新路径启动。
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const revision = digest(await readFile(source));
  const directory = join(staged, revision);
  const executable = join(directory, binary);
  const published = await readFile(executable).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!published || digest(published) !== revision) {
    await mkdir(directory, { recursive: true });
    const pending = join(directory, randomUUID() + ".tmp");
    await copyFile(source, pending);
    await rename(pending, executable);
  }
  // 首次加载开销留在开发构建阶段，只有能正常启动的版本才交给 Desktop。
  const probe = spawnSync(executable, ["--help"], {
    windowsHide: true,
    stdio: "ignore",
  });
  if (probe.error) throw probe.error;
  if (probe.status !== 0) throw new Error("PPTX 开发版启动检查失败");
  const pending = join(staged, randomUUID() + ".tmp");
  await writeFile(pending, revision);
  await rename(pending, join(staged, "current"));
  // Windows 锁定仍在运行的旧程序，等下一次构建再清理。
  for (const item of await readdir(staged, { withFileTypes: true })) {
    if (
      !item.isDirectory() ||
      item.name === revision ||
      !/^[a-f0-9]{64}$/.test(item.name)
    )
      continue;
    const old = join(staged, item.name);
    await unlink(join(old, binary))
      .then(() => rmdir(old))
      .catch((error) => {
        if (
          !["EBUSY", "EPERM", "EACCES", "ENOENT", "ENOTEMPTY"].includes(
            error.code,
          )
        )
          throw error;
      });
  }
}
