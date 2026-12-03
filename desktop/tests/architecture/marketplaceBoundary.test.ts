import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("企业市场只通过注册的专用原生命令访问", () => {
  const host = readFileSync("src/plugins/host/adapters/marketplace.ts", "utf8");
  const registration = readFileSync("src-tauri/src/lib.rs", "utf8");
  const commandNames = [
    "marketplace_open",
    "marketplace_close",
    "marketplace_list",
    "marketplace_detail",
    "marketplace_prepare",
    "marketplace_install",
    "marketplace_discard",
  ];
  expect(
    [...host.matchAll(/invoke<[^>]+>\("(\w+)"/g)]
      .map((match) => match[1])
      .sort(),
  ).toEqual(commandNames.sort());
  for (const command of commandNames)
    expect(registration).toContain(`marketplace::${command},`);
  const renderer = readFileSync(
    "src/plugins/marketplace/ui/MarketPage.tsx",
    "utf8",
  );
  expect(renderer).not.toMatch(
    /\bfetch\s*\(|apiFetch|X-Auth-Token|@tauri-apps/,
  );
});

it("企业市场与本地 MCP 共用列表行和右侧详情容器", () => {
  for (const path of [
    "src/plugins/marketplace/ui/MarketPage.tsx",
    "src/plugins/mcp/ui/McpView.tsx",
  ]) {
    const view = readFileSync(path, "utf8");
    expect(view).toContain("shared/ui/CapabilityListRow.tsx");
    expect(view).toContain("<CapabilityListRow");
    expect(view).toContain("shared/ui/controls/EdgeDrawer.tsx");
    expect(view).toContain("<EdgeDrawer");
  }
});

it("市场详情复用共享 Markdown 并通过宿主打开外链", () => {
  const renderer = readFileSync(
    "src/plugins/marketplace/ui/MarketPage.tsx",
    "utf8",
  );
  const plugin = readFileSync("src/plugins/marketplace/index.ts", "utf8");
  expect(renderer).toContain("shared/ui/MarkdownView.tsx");
  expect(renderer).toMatch(
    /<MarkdownView\s+text=\{detail\.content\}[^>]*canRenderMedia=\{false\}/,
  );
  expect(renderer).not.toMatch(
    /<MarkdownView[^>]*(fileRoot|replyFiles|canUseCodeRenderers)=/,
  );
  expect(plugin).toContain("onOpenExternal: host.shell.openExternal");
});
