import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sidecarDir = fileURLToPath(new URL("../services/agent-browser/", import.meta.url));
const dist = join(sidecarDir, "dist");
const receipt = join(sidecarDir, ".fetch-receipt.json");
const manifestBytes = await readFile(join(sidecarDir, "version.json"));
const manifest = JSON.parse(manifestBytes.toString("utf8"));
const platform = `${process.platform}-${process.arch}`;
const target = manifest.assets[platform];
if (!target) {
  throw new Error(`agent-browser sidecar 不支持当前平台 ${platform}`);
}

const executable = join(dist, target.output);
const key = createHash("sha256").update(platform).update(manifestBytes).digest("hex");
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

if (!process.argv.includes("--force") && (await hasCurrentBinary())) {
  console.log(`agent-browser sidecar 已就绪（${manifest.tag}，${platform}）`);
} else {
  const url = `https://github.com/${manifest.repo}/releases/download/${manifest.tag}/${target.asset}`;
  const suffix = randomUUID();
  const candidate = join(dist, `${target.output}.${suffix}.tmp`);
  const receiptCandidate = `${receipt}.${suffix}.tmp`;
  await mkdir(dist, { recursive: true });
  try {
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) {
      throw new Error(`下载 agent-browser 失败（HTTP ${response.status}）：${url}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    await writeFile(candidate, bytes);
    if (process.platform !== "win32") await chmod(candidate, 0o755);
    const digest = sha256(bytes);
    await writeFile(receiptCandidate, JSON.stringify({ key, tag: manifest.tag, sha256: digest }) + "\n");
    await rename(candidate, executable);
    await rename(receiptCandidate, receipt);
    console.log(`agent-browser sidecar 已下载（${manifest.tag}，${platform}，SHA256 ${digest}）`);
  } finally {
    await rm(candidate, { force: true });
    await rm(receiptCandidate, { force: true });
  }
}
