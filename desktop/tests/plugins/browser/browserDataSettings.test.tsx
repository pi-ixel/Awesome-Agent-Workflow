import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowserDataSettings } from "../../../src/plugins/browser/ui/BrowserDataSettings.tsx";
import type { BrowserHost } from "../../../src/plugins/host/browser/types.ts";
import type { BrowserSettingsSession } from "../../../src/plugins/browser/ui/settings.tsx";
import { createTestBrowserHost } from "../../helpers/browserHost.ts";

describe("设置中的浏览器数据", () => {
  it("全局清理成功后退出 AAW", async () => {
    const host = createTestBrowserHost();
    const logout = vi.fn(() => Promise.resolve());
    host.clearAllData = vi
      .fn<BrowserHost["clearAllData"]>()
      .mockResolvedValue({ status: "completed", items: [] });
    render(<BrowserDataSettings host={host} onGlobalClear={logout} />);
    fireEvent.click(screen.getByRole("button", { name: "清除全部浏览器数据" }));
    expect(screen.getByRole("alert")).toHaveTextContent("并退出 AAW");
    expect(logout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认清理" }));
    await vi.waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
  });

  it("没有当前会话时保留全局清理入口，且不创建浏览器", () => {
    const host = createTestBrowserHost();
    const createSpace = vi.spyOn(host, "createSpace");
    render(<BrowserDataSettings host={host} />);
    for (const name of [
      "清除共享浏览器缓存",
      "清除当前站点",
      "清除当前会话数据",
      "清除当前工作区",
    ]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(
      screen.getByRole("button", { name: "清除全部浏览器数据" }),
    ).toBeEnabled();
    expect(createSpace).not.toHaveBeenCalled();
  });

  it("站点清理固定到确认时所显示的目标", async () => {
    const host = createTestBrowserHost();
    const clearSite = vi.spyOn(host, "clearSiteData");
    const browser: BrowserSettingsSession = {
      activeTab: {
        tabId: "tab-a",
        sessionId: "session-a",
        generation: 1,
        lifecycle: "ready",
        committedUrl: "https://original.test/path",
        control: {
          controller: "user",
          generation: 1,
          ownerSessionId: "session-a",
        },
      },
      hasReadyTab: true,
      refresh: () => Promise.resolve(),
      restore: {
        enabled: false,
        isSaving: false,
        toggle: () => Promise.resolve(),
      },
    };
    const { rerender } = render(
      <BrowserDataSettings
        host={host}
        sessionId="session-a"
        browser={browser}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "清除当前站点" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "https://original.test",
    );
    rerender(
      <BrowserDataSettings
        host={host}
        sessionId="session-a"
        browser={{
          ...browser,
          activeTab: {
            ...browser.activeTab!,
            committedUrl: "https://different.test/",
          },
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "确认清理" }));
    await screen.findByRole("region", { name: "清理结果" });
    expect(clearSite).toHaveBeenCalledExactlyOnceWith(
      "session-a",
      "https://original.test",
    );
  });

  it("显示真实聚合和子项结果，重试该范围后展示新结果", async () => {
    const fake = createTestBrowserHost();
    const first = {
      status: "partially_completed",
      items: [
        { itemId: "cache", status: "completed" },
        { itemId: "site-data", status: "failed" },
        { itemId: "evidence", status: "cancelled" },
        { itemId: "unknown-area", status: "unknown" },
      ],
    };
    const second = {
      status: "completed",
      items: [
        { itemId: "cache", status: "completed" },
        { itemId: "site-data", status: "completed" },
        { itemId: "evidence", status: "completed" },
        { itemId: "unknown-area", status: "completed" },
      ],
    };
    const clearAllData = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    fake.clearAllData = clearAllData;
    render(<BrowserDataSettings host={fake} sessionId="session-a" />);
    fireEvent.click(screen.getByRole("button", { name: "清除全部浏览器数据" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清理" }));

    expect(await screen.findByText("partially_completed")).toBeInTheDocument();
    expect(screen.getByText("site-data")).toBeInTheDocument();
    expect(screen.getByText("failed")).toBeInTheDocument();
    expect(screen.getByText("cancelled")).toBeInTheDocument();
    expect(screen.getByText("unknown")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试该范围清理" }));
    expect(
      await screen.findByText("completed", { selector: "strong" }),
    ).toBeInTheDocument();
    expect(clearAllData).toHaveBeenCalledTimes(2);
  });

  it("清理确认默认聚焦取消，进行中的清理可以停止剩余子项且不能重复提交", async () => {
    const fake = createTestBrowserHost();
    let complete!: () => void;
    const operation = new Promise<{ status: "completed"; items: [] }>(
      (resolve) => {
        complete = () => resolve({ status: "completed", items: [] });
      },
    );
    const clear = vi
      .fn<BrowserHost["clearAllData"]>()
      .mockReturnValue(operation);
    const cancelCleanup = vi.fn().mockResolvedValue(undefined);
    fake.clearAllData = clear;
    fake.cancelCleanup = cancelCleanup;
    render(<BrowserDataSettings host={fake} sessionId="session-a" />);
    const trigger = screen.getByRole("button", { name: "清除全部浏览器数据" });
    const scope = () =>
      screen.getByRole("group", { name: "确认清理浏览器数据" });
    fireEvent.click(trigger);
    const cancel = within(scope()).getByRole("button", { name: "取消" });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(clear).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const confirmation = within(scope()).getByRole("button", {
      name: "确认清理",
    });
    fireEvent.click(confirmation);
    expect(confirmation).toBeDisabled();
    fireEvent.click(confirmation);
    expect(clear).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "取消剩余子项" }));
    expect(cancelCleanup).toHaveBeenCalledWith(clear.mock.calls[0]?.[0]);
    complete();
    await screen.findByRole("region", { name: "清理结果" });
    expect(
      screen.queryByRole("group", { name: "确认清理浏览器数据" }),
    ).toBeNull();
  });
});
