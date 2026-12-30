import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DeskPilotSettings } from "../../../src/plugins/deskpilot/ui/Settings.tsx";
import type { DeskPilotService } from "../../../src/plugins/deskpilot/service.ts";
import { HintTooltip } from "../../../src/shared/ui/controls/HintTooltip.tsx";

it("管理界面支持禁用、撤销、导出和二次确认范围清理", async () => {
  const service: DeskPilotService = {
    isEnabled: () => true,
    setEnabled: vi.fn(() => Promise.resolve()),
    status: vi.fn(() =>
      Promise.resolve({
        running: true,
        sessions: 1,
        authorized_sessions: ["session-a"],
      }),
    ),
    revoke: vi.fn(() => Promise.resolve()),
    listAllowedApps: vi.fn(() => Promise.resolve([])),
    addAllowedApp: vi.fn(() => Promise.resolve()),
    removeAllowedApp: vi.fn(() => Promise.resolve()),
    exportAudit: vi.fn(() => Promise.resolve("C:/audit/hash.jsonl")),
    cleanupAudit: vi.fn(() => Promise.resolve()),
  };
  render(<DeskPilotSettings service={service} />);
  await screen.findByText("会话 session-a");

  fireEvent.click(
    screen.getByRole("switch", { name: "启用 DeskPilot 桌面自动化" }),
  );
  await waitFor(() => expect(service.setEnabled).toHaveBeenCalledWith(false));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "撤销授权" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "撤销授权" }));
  await waitFor(() => expect(service.revoke).toHaveBeenCalledWith("session-a"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "导出审计" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "导出审计" }));
  await screen.findByText("审计已导出：C:/audit/hash.jsonl");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "清理审计" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "清理审计" }));
  expect(service.cleanupAudit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认清理该会话" }));
  await waitFor(() =>
    expect(service.cleanupAudit).toHaveBeenCalledWith("session-a"),
  );
});

it("白名单支持添加和删除始终允许的应用", async () => {
  const service: DeskPilotService = {
    isEnabled: () => true,
    setEnabled: vi.fn(() => Promise.resolve()),
    status: vi.fn(() => Promise.resolve({ running: true, sessions: 0 })),
    revoke: vi.fn(() => Promise.resolve()),
    listAllowedApps: vi.fn(() => Promise.resolve(["calculatorapp.exe"])),
    addAllowedApp: vi.fn(() => Promise.resolve()),
    removeAllowedApp: vi.fn(() => Promise.resolve()),
    exportAudit: vi.fn(() => Promise.resolve("C:/audit/hash.jsonl")),
    cleanupAudit: vi.fn(() => Promise.resolve()),
  };
  render(<DeskPilotSettings service={service} />);
  await screen.findByText("始终允许的应用");
  expect(await screen.findByText("calculatorapp.exe")).toBeInTheDocument();

  fireEvent.change(screen.getByRole("textbox", { name: "应用标识" }), {
    target: { value: "notepad.exe" },
  });
  fireEvent.click(screen.getByRole("button", { name: "添加应用" }));
  await waitFor(() =>
    expect(service.addAllowedApp).toHaveBeenCalledWith("notepad.exe"),
  );

  fireEvent.click(
    screen.getByRole("button", { name: "删除 calculatorapp.exe" }),
  );
  await waitFor(() =>
    expect(service.removeAllowedApp).toHaveBeenCalledWith("calculatorapp.exe"),
  );
});

it("提供 Computer Use 与授权审计的键盘可访问说明", async () => {
  const service: DeskPilotService = {
    isEnabled: () => true,
    setEnabled: vi.fn(() => Promise.resolve()),
    status: vi.fn(() => Promise.resolve({ running: true, sessions: 0 })),
    revoke: vi.fn(() => Promise.resolve()),
    listAllowedApps: vi.fn(() => Promise.resolve([])),
    addAllowedApp: vi.fn(() => Promise.resolve()),
    removeAllowedApp: vi.fn(() => Promise.resolve()),
    exportAudit: vi.fn(() => Promise.resolve("C:/audit/hash.jsonl")),
    cleanupAudit: vi.fn(() => Promise.resolve()),
  };
  render(
    <>
      <HintTooltip />
      <DeskPilotSettings service={service} />
    </>,
  );
  await screen.findByText("授权与审计");

  const computerUseHelp = screen.getByRole("button", {
    name: "Computer Use 功能说明",
  });
  fireEvent.focus(computerUseHelp);
  expect(screen.getByRole("tooltip").textContent).toContain("AAW 审批体系");
  fireEvent.keyDown(computerUseHelp, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();

  const auditHelp = screen.getByRole("button", { name: "授权与审计说明" });
  fireEvent.focus(auditHelp);
  const tooltip = screen.getByRole("tooltip").textContent ?? "";
  expect(tooltip).toContain("撤销授权");
  expect(tooltip).toContain("不删除始终允许的应用");
  expect(tooltip).toContain("导出审计");
  expect(tooltip).toContain("清理审计");
  expect(tooltip).toContain("二次确认");
  fireEvent.keyDown(auditHelp, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
});
