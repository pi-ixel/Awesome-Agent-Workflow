import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sidecarDir = fileURLToPath(new URL("../services/ops-sidecar/", import.meta.url));
const dist = join(sidecarDir, "dist");
const receipt = join(sidecarDir, ".build-receipt.json");
const manifestBytes = await readFile(join(sidecarDir, "version.json"));
const manifest = JSON.parse(manifestBytes);
const patch = join(sidecarDir, manifest.patch);
const platform = `${process.platform}-${process.arch}`;
const target = manifest.targets[platform];
if (!target) throw new Error(`运维 sidecar 不支持构建平台 ${platform}`);
const filename = process.platform === "win32" ? "ops-sidecar.exe" : "ops-sidecar";
const executable = join(dist, filename);
const test = process.argv.includes("--test");
const key = createHash("sha256").update(platform).update(manifestBytes)
  .update(await readFile(patch)).digest("hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function hasCurrentBinary() {
  try {
    const prior = JSON.parse(await readFile(receipt, "utf8"));
    return prior.key === key && prior.sha256 === sha256(await readFile(executable));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
}

function run(command, args, cwd, options = {}) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 执行失败（退出码 ${result.status}）`);
  return result.stdout;
}

if (!test && !process.argv.includes("--force") && await hasCurrentBinary()) {
  console.log(`运维 sidecar 已校验（${manifest.tag} + PPTX SFTP，${platform}）`);
} else {
  const tempRoot = await realpath(tmpdir());
  const work = await mkdtemp(join(tempRoot, "aaw-ops-sidecar-"));
  const installSuffix = randomUUID();
  const candidate = join(dist, `${filename}.${installSuffix}.tmp`);
  const receiptCandidate = `${receipt}.${installSuffix}.tmp`;
  try {
    const source = join(work, "source");
    await mkdir(source);
    const localRepo = process.env.OPSCOPILOT_REPO;
    const repo = localRepo ? resolve(localRepo) : join(work, "upstream");
    if (!localRepo) {
      run("git", ["clone", "--quiet", "--filter=blob:none", "--no-checkout",
        "--depth", "1", "--branch", manifest.tag,
        `https://github.com/${manifest.repo}.git`, repo], work);
      const head = run("git", ["rev-parse", "HEAD"], repo,
        { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
      if (head !== manifest.commit) throw new Error("OpsCopilot 标签提交与锁定值不符");
    }
    const archive = join(work, "source.tar");
    run("git", ["archive", "--format=tar", `--output=${archive}`, manifest.commit,
      "go.mod", "go.sum", "cmd/ops-sidecar", "pkg", "internal"], repo);
    run("tar", ["-xf", archive, "-C", source], work);
    run("git", ["apply", "--ignore-space-change", patch], source);
    const env = { ...process.env, GOTOOLCHAIN: manifest.goToolchain,
      CGO_ENABLED: "0", GOOS: target.os, GOARCH: target.arch };
    if (test) {
      run("go", ["test", "-mod=readonly", "-trimpath", "-buildvcs=false", "./pkg/opssidecar"], source, { env });
    }
    const binary = join(work, filename);
    run("go", ["build", "-mod=readonly", "-trimpath", "-buildvcs=false",
      "-ldflags", "-s -w", "-o", binary, "./cmd/ops-sidecar"], source, { env });
    await mkdir(dist, { recursive: true });
    await copyFile(binary, candidate);
    if (process.platform !== "win32") await chmod(candidate, 0o755);
    const digest = sha256(await readFile(candidate));
    await writeFile(receiptCandidate, JSON.stringify({ key, sha256: digest }) + "\n");
    await rename(candidate, executable);
    await rename(receiptCandidate, receipt);
    console.log(`运维 sidecar 已构建（${manifest.commit}，${platform}，SHA256 ${digest}）`);
  } finally {
    await rm(candidate, { force: true });
    await rm(receiptCandidate, { force: true });
    if (dirname(await realpath(work)) === tempRoot)
      await rm(work, { recursive: true, force: true });
  }
}
