import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

function resources(config: string) {
  const manifest = JSON.parse(readFileSync("src-tauri/" + config, "utf8")) as {
    bundle: { resources: Record<string, string> };
  };
  return manifest.bundle.resources;
}

it("源码集中在 services，安装包仍使用升级与回滚认识的相对路径", () => {
  const packaged = {
    ...resources("tauri.conf.json"),
    ...resources("tauri.full-offline.conf.json"),
  };
  for (const name of [
    "workflow-engine",
    "presentation",
    "voice-input",
    "agent-browser",
    "ops-sidecar",
    "deskpilot",
  ]) {
    const source = "../services/" + name + "/";
    const key = name === "deskpilot" ? source : source + "dist/";
    expect(packaged[key], name).toBe(name + "/");
    expect(statSync(resolve("src-tauri", source)).isDirectory()).toBe(true);
  }
});

it("发布流程引用的 Git 树和构建脚本在当前检出中存在", () => {
  const workflow = readFileSync(".github/workflows/desktop.yml", "utf8");
  const trees = [...workflow.matchAll(/git rev-parse HEAD:([\w./-]+)/g)].map(
    (match) => match[1]!,
  );
  expect(trees).toContain("services/workflow-engine");
  expect(trees).toContain("services/ops-sidecar");
  for (const input of trees) {
    const entry = statSync(input);
    expect(
      input.startsWith("services/") ? entry.isDirectory() : entry.isFile(),
      input,
    ).toBe(true);
  }

  for (const step of workflow.matchAll(/uses: \.\/([\w/-]+)/g)) {
    expect(statSync(step[1] + "/action.yml").isFile()).toBe(true);
  }
});

it("工作流构建所需的双平台问题池均随仓库提供", () => {
  for (const file of ["linux/mcp_server", "windows/mcp_server.exe"]) {
    const binary = statSync("services/question-tracker/bin/" + file);
    expect(binary.isFile()).toBe(true);
    expect(binary.size).toBeGreaterThan(0);
  }
});
