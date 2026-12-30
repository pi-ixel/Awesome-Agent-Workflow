import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MarketPage } from "../../../src/plugins/marketplace/ui/MarketPage.tsx";
import type {
  MarketplaceDetail,
  MarketplaceHost,
  MarketplaceSession,
} from "../../../src/contracts/marketplace/types.ts";

const entry = {
  id: "sample",
  name: "示例工具",
  version: "1.0",
  publisher: "示例发布商",
  description: "示例说明",
  tags: ["测试", "质量"],
  categories: ["开发工具"],
  downloads: 1284,
  rating: 4.8,
};

function setup({
  ready = true,
  initialKeyword,
  initialPage,
  kind = "mcp",
  content = "详细说明",
}: {
  ready?: boolean;
  initialKeyword?: string;
  initialPage?: number;
  kind?: "mcp" | "skill";
  content?: string;
} = {}) {
  const detail: MarketplaceDetail = {
    entry,
    content,
    incompatible: null,
  };
  const session = {
    list: vi.fn<MarketplaceSession["list"]>().mockResolvedValue({
      entries: [entry],
      more: false,
      total: 1,
      pageSize: 10,
    }),
    detail: vi.fn<MarketplaceSession["detail"]>().mockResolvedValue(detail),
    prepare: vi.fn<MarketplaceSession["prepare"]>().mockResolvedValue({
      id: 5,
      target: "CodeAgent · Managed MCP（导入后禁用）",
      files: [],
      endpoint: "https://example.com/mcp",
      command: null,
      credentials: ["authorization"],
    }),
    install: vi.fn<MarketplaceSession["install"]>().mockResolvedValue("sample"),
    discard: vi
      .fn<MarketplaceSession["discard"]>()
      .mockResolvedValue(undefined),
    close: vi.fn<MarketplaceSession["close"]>().mockResolvedValue(undefined),
  };
  const host = {
    open: vi.fn<MarketplaceHost["open"]>().mockResolvedValue(session),
  };
  const onViewLocal = vi.fn();
  const onInstalled = vi.fn();
  const onConfigure = vi.fn();
  const onPageChange = vi.fn();
  const onOpenExternal = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <MarketPage
      host={host}
      kind={kind}
      initialKeyword={initialKeyword}
      initialPage={initialPage}
      checkCodeAgent={() => Promise.resolve(ready)}
      onConfigure={onConfigure}
      onOpenExternal={onOpenExternal}
      onSearch={() => {}}
      onPageChange={onPageChange}
      onInstalled={onInstalled}
      onViewLocal={onViewLocal}
    />,
  );
  return {
    host,
    session,
    onViewLocal,
    onConfigure,
    onInstalled,
    onPageChange,
    onOpenExternal,
    view,
  };
}

async function openItem() {
  fireEvent.click(await screen.findByRole("button", { name: /示例工具/ }));
  await screen.findByRole("heading", { name: "示例工具" });
}

it.each(["skill", "mcp"] as const)(
  "%s 详情渲染 Markdown，只有 HTTPS 链接可以打开",
  async (kind) => {
    const content = [
      "## 使用说明",
      "",
      "1. 请运行 `sample`。",
      "",
      "| 参数 | 类型 |",
      "| --- | --- |",
      "| name | string |",
      "",
      "[官方文档](https://example.invalid/docs) [旧文档](http://example.invalid/docs) [本地文档](./README.md) [带凭据的链接](https://user:password@example.invalid/docs)",
      "",
      "![用法图](https://example.invalid/image.png)",
      "",
      '<img src="https://example.invalid/html.png" alt="说明图">',
      "",
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
    ].join("\n");
    const { onOpenExternal } = setup({ kind, content });
    expect(
      await screen.findByRole("button", { name: /示例工具/ }),
    ).not.toHaveTextContent("使用说明");
    await openItem();
    const contentRegion = screen.getByRole("region", { name: "市场条目正文" });
    const body = within(contentRegion);
    expect(
      body.getByRole("heading", { name: "使用说明", level: 2 }),
    ).toBeVisible();
    expect(body.getByRole("listitem")).toHaveTextContent("请运行 sample");
    expect(body.getByRole("table")).toHaveTextContent("name");
    expect(body.getByText("用法图")).toBeVisible();
    expect(body.getByText("说明图")).toBeVisible();
    expect(body.queryByRole("img")).toBeNull();
    expect(contentRegion.querySelector("pre code")).toHaveTextContent(
      "flowchart LR A --> B",
    );
    expect(body.queryByRole("group", { name: "Mermaid 显示方式" })).toBeNull();
    for (const name of ["旧文档", "本地文档", "带凭据的链接"]) {
      expect(body.getByText(name)).toBeVisible();
      expect(body.queryByRole("button", { name })).toBeNull();
    }
    expect(onOpenExternal).not.toHaveBeenCalled();
    fireEvent.click(body.getByRole("button", { name: "官方文档" }));
    expect(onOpenExternal).toHaveBeenCalledExactlyOnceWith(
      "https://example.invalid/docs",
    );
  },
);

it("页码只请求目标页并替换结果，新搜索从第一页开始", async () => {
  const { session, onPageChange } = setup({
    initialKeyword: "旧查询",
    initialPage: 2,
  });
  session.list.mockResolvedValueOnce({
    entries: [entry],
    more: true,
    total: 42,
    pageSize: 10,
  });
  await screen.findByRole("button", { name: /示例工具/ });
  expect(session.list.mock.calls).toEqual([["旧查询", 2]]);
  session.list.mockResolvedValueOnce({
    entries: [{ ...entry, id: "page-five", name: "第五页条目" }],
    more: false,
    total: 42,
    pageSize: 10,
  });
  fireEvent.click(screen.getByRole("button", { name: "第 5 页" }));
  await screen.findByRole("button", { name: /第五页条目/ });
  expect(screen.queryByRole("button", { name: /示例工具/ })).toBeNull();
  expect(session.list).toHaveBeenLastCalledWith("旧查询", 5);
  expect(onPageChange).toHaveBeenLastCalledWith(5);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "新查询" },
  });
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("button", { name: /示例工具/ });
  expect(session.list).toHaveBeenLastCalledWith("新查询", 1);
  expect(onPageChange).toHaveBeenLastCalledWith(1);
});

it("详情保留市场列表，关闭恢复原行焦点并丢弃预检", async () => {
  const { session } = setup();
  await openItem();
  const row = screen.getByRole("button", { name: "示例工具" });
  expect(row).toBeVisible();
  expect(row).toHaveTextContent("开发工具");
  expect(row).toHaveTextContent("测试");
  expect(row).toHaveTextContent("下载 1,284");
  expect(row).toHaveTextContent("评分 4.8");
  fireEvent.click(screen.getByRole("button", { name: "导入到 CodeAgent" }));
  await screen.findByRole("button", { name: "确认导入" });
  fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));
  expect(row).toHaveFocus();
  expect(screen.queryByRole("complementary", { name: "市场详情" })).toBeNull();
  await waitFor(() =>
    expect(session.discard).toHaveBeenCalledExactlyOnceWith(5),
  );
  expect(session.install).not.toHaveBeenCalled();
});

it("stdio 预检展示实际启动命令和需要的凭据字段", async () => {
  const { session } = setup();
  session.prepare.mockResolvedValueOnce({
    id: 6,
    target: "CodeAgent · 原生 stdio MCP（导入后禁用）",
    files: [],
    command: ["uvx", "test-server", "--label", "two words"],
    endpoint: null,
    credentials: ["TOKEN"],
  });
  await openItem();
  fireEvent.click(screen.getByRole("button", { name: "导入到 CodeAgent" }));
  expect(
    await screen.findByText('uvx test-server --label "two words"'),
  ).toBeVisible();
  expect(screen.getByText("导入后配置本地凭据 TOKEN")).toBeVisible();
  expect(session.install).not.toHaveBeenCalled();
});

it("确认预检后才提交，并留在页内详情查看本地条目", async () => {
  const { host, session, onViewLocal, onInstalled, view } = setup();
  await openItem();
  expect(host.open).toHaveBeenCalledExactlyOnceWith("mcp");
  expect(session.detail).toHaveBeenCalledWith("sample");
  expect(session.prepare).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole("button", { name: "导入到 CodeAgent" }),
  );
  expect(
    await screen.findByText("CodeAgent · Managed MCP（导入后禁用）"),
  ).toBeVisible();
  expect(session.prepare).toHaveBeenCalledWith("sample", "1.0");
  expect(session.install).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
  expect(await screen.findByText("已导入 · 禁用 · sample")).toBeVisible();
  expect(session.install).toHaveBeenCalledExactlyOnceWith(5);
  expect(onInstalled).toHaveBeenCalledOnce();
  expect(onViewLocal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "查看本地条目" }));
  expect(onViewLocal).toHaveBeenCalledOnce();
  view.unmount();
  await waitFor(() => expect(session.close).toHaveBeenCalledOnce());
});

it("预检时授权失效保留条目，恢复后重读授权列表，提交仍需要确认", async () => {
  const { session } = setup();
  session.prepare.mockRejectedValueOnce({
    code: "login",
    message: "需要企业市场授权",
  });
  await openItem();
  fireEvent.click(
    await screen.findByRole("button", { name: "导入到 CodeAgent" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "需要企业市场授权",
  );
  fireEvent.click(screen.getByRole("button", { name: "授权后重试" }));
  await screen.findByRole("heading", { name: "示例工具" });
  expect(session.list).toHaveBeenCalledTimes(2);
  expect(session.detail).toHaveBeenCalledTimes(2);
  expect(session.install).not.toHaveBeenCalled();
});

it("CodeAgent 未配置时可浏览详情并进入设置", async () => {
  const { session, onConfigure } = setup({ ready: false });
  await openItem();
  fireEvent.click(
    await screen.findByRole("button", { name: "请先配置 CodeAgent" }),
  );
  expect(onConfigure).toHaveBeenCalledOnce();
  expect(session.prepare).not.toHaveBeenCalled();
});

it.each(["skill", "mcp"] as const)(
  "%s 检测到登录态变化后保留搜索词并从第一页加载",
  async (kind) => {
    const { session } = setup({ kind, initialKeyword: "测试查询" });
    const oldItem = await screen.findByRole("button", { name: /示例工具/ });
    session.detail.mockRejectedValueOnce({
      code: "account_changed",
      message: "市场登录态已变化",
    });
    session.list.mockResolvedValueOnce({
      entries: [{ ...entry, id: "new", name: "新身份条目" }],
      more: false,
      total: 1,
      pageSize: 10,
    });
    fireEvent.click(oldItem);
    expect(
      await screen.findByRole("button", { name: /新身份条目/ }),
    ).toBeVisible();
    expect(screen.queryByText("示例工具")).toBeNull();
    expect(
      screen.queryByRole("complementary", { name: "市场详情" }),
    ).toBeNull();
    expect(screen.getByRole("searchbox", { name: "搜索企业市场" })).toHaveValue(
      "测试查询",
    );
    expect(session.list.mock.calls).toEqual([
      ["测试查询", 1],
      ["测试查询", 1],
    ]);
  },
);

it("CodeAgent 登录态失效后清空旧列表，授权后重试从首页读取", async () => {
  const { session } = setup({ initialKeyword: "测试查询" });
  const oldItem = await screen.findByRole("button", { name: /示例工具/ });
  session.detail.mockRejectedValueOnce({
    code: "codeagent_login",
    message: "请先登录 CodeAgent，然后重试",
  });
  fireEvent.click(oldItem);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "请先登录 CodeAgent",
  );
  expect(screen.queryByText("示例工具")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "授权后重试" }));
  expect(await screen.findByRole("button", { name: /示例工具/ })).toBeVisible();
  expect(session.list).toHaveBeenLastCalledWith("测试查询", 1);
  expect(session.detail).toHaveBeenCalledOnce();
});

it("离开市场时等待已经确认的导入完成，再关闭原生会话", async () => {
  const { session, onInstalled, view } = setup();
  let finishInstall!: (name: string) => void;
  session.install.mockReturnValueOnce(
    new Promise((resolve) => {
      finishInstall = resolve;
    }),
  );
  await openItem();
  fireEvent.click(
    await screen.findByRole("button", { name: "导入到 CodeAgent" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "确认导入" }));
  view.unmount();
  await waitFor(() => expect(session.install).toHaveBeenCalledWith(5));
  expect(session.close).not.toHaveBeenCalled();
  finishInstall("sample");
  await waitFor(() => expect(session.close).toHaveBeenCalledOnce());
  expect(onInstalled).toHaveBeenCalledOnce();
});
