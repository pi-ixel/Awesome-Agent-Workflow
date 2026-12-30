import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

function violations(path: string, source: string) {
  const sdk = path === "codeagentSdk/sessions/mcp.ts";
  const transport = path === "codeagentSdk/sessions/transport.ts";
  const adapter = path === "host/adapters/mcp.ts";
  return [
    ...source.matchAll(
      /["'`](mcp\.(?:status|connect|disconnect|add|remove)|needs_auth|needs_client_registration|mcp_project_(?:sync|confirm))["'`]/g,
    ),
  ]
    .map((part) => part[1]!)
    .filter((value) => {
      if (value.startsWith("mcp_project_")) return !adapter;
      // 按名称覆盖没有归属前置条件。临时授权不能通过持久 API 注入。
      if (value === "mcp.add" || value === "mcp.remove") return true;
      return !sdk && !(transport && value === "mcp.status");
    });
}

it.each([
  [
    "project/sessions/sessionCoordinator.ts",
    'host.request("mcp.connect", input)',
  ],
  ["mcp/ui/McpView.tsx", 'if (status === "needs_auth") openLogin()'],
  ["mcp/runtime/management.ts", 'invoke("mcp_project_sync", input)'],
  [
    "codeagentSdk/sessions/mcp.ts",
    'request("mcp.add", { config: sessionTool })',
  ],
  ["codeagentSdk/sessions/transport.ts", 'retry("mcp.disconnect")'],
])("V23 阻止越界的 MCP 操作或字段解析 %s", (path, source) => {
  expect(violations(path, source)).toHaveLength(1);
  expect(
    violations("codeagentSdk/sessions/mcp.ts", 'request("mcp.status")'),
  ).toEqual([]);
  expect(violations("mcp/ui/McpView.tsx", "runtime.refresh(name)")).toEqual([]);
});

it("V23 业务层只使用公共状态和重试，SDK 不持久化会话能力", () => {
  const root = "src/plugins/";
  const invalid = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
    .flatMap((file) =>
      violations(
        file.replaceAll("\\", "/"),
        readFileSync(root + file, "utf8"),
      ).map((value) => file + " → " + value),
    );
  expect(invalid).toEqual([]);
});
