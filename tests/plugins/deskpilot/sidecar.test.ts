import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const directory = resolve(root, "services/deskpilot");
const executable = resolve(directory, "deskpilot.exe");
const manifestPath = resolve(directory, "manifest.json");
const policyPath = resolve(directory, "policy.yml");

it("sidecar 清单、真实 exe、policy 和回滚元数据一致", () => {
  expect(existsSync(executable), executable).toBe(true);
  expect(existsSync(manifestPath), manifestPath).toBe(true);
  expect(existsSync(policyPath), policyPath).toBe(true);

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    schemaVersion: number;
    version: string;
    executable: string;
    sha256: string;
    size: number;
    policySha256: string;
    rollback: { version: string; sha256: string };
  };
  const bytes = readFileSync(executable);
  const policy = readFileSync(policyPath);
  expect(manifest.schemaVersion).toBe(1);
  expect(manifest.executable).toBe("deskpilot.exe");
  expect(manifest.sha256).toBe(
    createHash("sha256").update(bytes).digest("hex"),
  );
  expect(manifest.size).toBe(statSync(executable).size);
  expect(manifest.size).toBeLessThanOrEqual(5 * 1024 * 1024);
  expect(manifest.policySha256).toBe(
    createHash("sha256").update(policy).digest("hex"),
  );
  expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(manifest.rollback.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(manifest.rollback.sha256).toMatch(/^[a-f0-9]{64}$/);
  const upstreamPolicyPath = resolve(root, "../../deskpilot/policy.yml");
  if (existsSync(upstreamPolicyPath)) {
    const normalize = (bytes: Buffer) =>
      bytes.toString("utf8").replaceAll("\r\n", "\n");
    expect(normalize(policy)).toBe(normalize(readFileSync(upstreamPolicyPath)));
  }
});

it("Tauri 打包配置包含独立 DeskPilot 资源目录", () => {
  const configuration = readFileSync(
    resolve(root, "src-tauri/tauri.conf.json"),
    "utf8",
  );
  expect(configuration).toContain('"../services/deskpilot/": "deskpilot/"');
});
