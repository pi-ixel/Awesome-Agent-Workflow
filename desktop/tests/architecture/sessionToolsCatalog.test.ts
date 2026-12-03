import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * 随会话下发 MCP 的插件必须同时登记到 MCP 页面（`mcp.registerBuiltin`），
 * 否则 Agent 能用、用户在插件管理里却看不到、无法检测。
 *
 * - project 定义会话附加工具入口，本身不下发；
 * - mcp 下发的是用户在页面上配置的服务，页面本来就列出它们。
 */
const exempt = new Set(["project", "mcp"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => readFileSync(join(dir, file), "utf8"));
}

it("随会话下发工具的插件都登记了 MCP 页面的内置服务", () => {
  const root = "src/plugins";
  const delivering: string[] = [];
  const missing: string[] = [];
  for (const plugin of readdirSync(root)) {
    if (exempt.has(plugin)) continue;
    const texts = sources(join(root, plugin));
    if (!texts.some((text) => /\.registerSessionTools\(/.test(text))) continue;
    delivering.push(plugin);
    if (!texts.some((text) => /\.registerBuiltin\(/.test(text)))
      missing.push(plugin);
  }
  // 扫描本身有效：至少认出这几个已知的下发方。
  expect(delivering).toEqual(
    expect.arrayContaining([
      "remoteProject",
      "taskBoard",
      "visual",
      "workflow",
    ]),
  );
  expect(missing).toEqual([]);
});
