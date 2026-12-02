import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
};

function setup({
  ready = true,
  initialKeyword,
  kind = "mcp",
}: {
  ready?: boolean;
  initialKeyword?: string;
  kind?: "mcp" | "skill";
} = {}) {
  const detail: MarketplaceDetail = {
    entry,
    content: "详细说明",
    incompatible: null,
  };
  const session = {
    list: vi
      .fn<MarketplaceSession["list"]>()
      .mockResolvedValue({ entries: [entry], more: false }),
    detail: vi.fn<MarketplaceSession["detail"]>().mockResolvedValue(detail),
    prepare: vi.fn<MarketplaceSession["prepare"]>().mockResolvedValue({
      id: 5,
      target: "CodeAgent · Managed MCP（导入后禁用）",
      files: [],
      endpoint: "https://example.com/mcp",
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
  const view = render(
    <MarketPage
      host={host}
      kind={kind}
      initialKeyword={initialKeyword}
      checkCodeAgent={() => Promise.resolve(ready)}
      onConfigure={onConfigure}
      onSearch={() => {}}
      onInstalled={onInstalled}
      onViewLocal={onViewLocal}
    />,
  );
  return { host, session, onViewLocal, onConfigure, onInstalled, view };
}

async function openItem() {
  fireEvent.click(await screen.findByRole("button", { name: /示例工具/ }));
  await screen.findByRole("heading", { name: "示例工具" });
}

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
    });
    fireEvent.click(oldItem);
    expect(
      await screen.findByRole("button", { name: /新身份条目/ }),
    ).toBeVisible();
    expect(screen.queryByText("示例工具")).toBeNull();
    expect(screen.queryByRole("button", { name: "返回市场" })).toBeNull();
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
