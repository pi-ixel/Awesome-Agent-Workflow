import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { version as desktopVersion } from "../../package.json";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import * as skillsPlugin from "../../src/plugins/skills/index.ts";
import { WorkbenchContext } from "../../src/plugins/workbench/ui/bindings/react.ts";
import SettingsPage from "../../src/plugins/workbench/ui/SettingsPage";
import { createTestDesktopRuntime } from "../helpers/desktopRuntime.ts";
import {
  agentService,
  openTab,
  projectPreferences,
  renderSettingsPage,
  settingsWorkbench,
  setupSettingsRuntime,
  skillsService,
} from "../helpers/settingsPageFixture.tsx";

it("工具路径页保持挂载，Skills 卸载和重装只更新技能设置区", async () => {
  let root: Context | undefined;
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: () => Promise.resolve() },
    undefined,
    (context) => {
      root = context;
      return installDesktopWorkbench(context);
    },
  );
  try {
    const { workbench, skills } = await runtime.ready;
    const [fiber] = root?.registry.get(skillsPlugin)?.fibers ?? [];
    if (!root || !fiber) throw new Error("Skills fiber is missing");
    const context = root;
    const oldSource = skills.source.getSnapshot();
    render(
      <WorkbenchContext.Provider value={workbench}>
        <SettingsPage />
      </WorkbenchContext.Provider>,
    );
    await openTab("工具路径");
    const directory = "D:/skills-settings-reload";
    act(() => skills.setSourceDirectory(directory));
    const toolPath = screen
      .getAllByRole("heading", { name: "工具路径" })
      .at(-1);
    expect(screen.getByLabelText("AAW skills 安装源目录")).toHaveValue(
      directory,
    );
    expect(screen.getByLabelText("AAW skills 安装器")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));
    const confirmation = screen.getByRole("alertdialog", {
      name: "恢复默认设置确认",
    });
    expect(confirmation).toHaveTextContent("Skills 源目录");
    await act(() => fiber.dispose());
    expect(confirmation).not.toHaveTextContent("Skills 源目录");
    expect(screen.queryByLabelText("AAW skills 安装源目录")).toBeNull();
    expect(screen.queryByLabelText("AAW skills 安装器")).toBeNull();
    expect(screen.getAllByRole("heading", { name: "工具路径" }).at(-1)).toBe(
      toolPath,
    );
    await act(async () => {
      await context.plugin(skillsPlugin);
    });
    expect(confirmation).toHaveTextContent("Skills 源目录");
    expect(screen.getByLabelText("AAW skills 安装源目录")).toHaveValue(
      directory,
    );
    expect(screen.getByLabelText("AAW skills 安装器")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "工具路径" }).at(-1)).toBe(
      toolPath,
    );
    act(() => context.skills.setSourceDirectory(oldSource));
  } finally {
    await runtime.shutdown();
  }
});

describe("SettingsPage（侧边 Tab 版）", () => {
  beforeEach(({ onTestFinished }) => setupSettingsRuntime(onTestFinished));

  it("浏览器数据和标签视口设置分别展示", async () => {
    await renderSettingsPage();
    await openTab("浏览器数据");
    expect(screen.getByRole("heading", { name: "站点权限" })).toBeVisible();
    expect(screen.queryByRole("spinbutton", { name: "自由视口宽" })).toBeNull();
    await openTab("浏览器");
    expect(
      screen.getByRole("switch", { name: "重启后恢复标签" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("spinbutton", { name: "自由视口宽" }),
    ).toBeDisabled();
  });

  it("侧栏 Tab 切换分片；默认落在「外观」", async () => {
    await renderSettingsPage();
    const groups = within(
      screen.getByRole("tablist", { name: "设置页签" }),
    ).getAllByRole("group");
    expect(
      groups.map((group) => [
        document.getElementById(group.getAttribute("aria-labelledby")!)
          ?.textContent,
        within(group)
          .getAllByRole("tab")
          .map((tab) => tab.textContent),
      ]),
    ).toEqual([
      [
        "基础设置",
        ["外观", "代码智能", "快捷键", "更新", "远程主机", "实验性功能"],
      ],
      [
        "Agent 能力",
        [
          "Agent",
          "工具路径",
          "会话与审批",
          "浏览器",
          "自动任务",
          "DPComputer Use",
        ],
      ],
      ["数据与统计", ["存储", "归档管理", "浏览器数据"]],
    ]);
    // 默认 Tab：外观（语言 / 主题 / 关于在位，工具路径行不可见）
    expect(screen.getByRole("tab", { name: "外观" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("界面语言")).toBeInTheDocument();
    expect(screen.getByText("版本")).toBeInTheDocument();
    expect(
      within(screen.getByLabelText("关于")).getByText(desktopVersion),
    ).toBeVisible();
    expect(screen.getByRole("dialog", { name: "设置" })).toHaveAttribute(
      "aria-modal",
      "true",
    );
    expect(screen.getByRole("button", { name: "关闭设置" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("自动保存");
    expect(screen.getByRole("status")).toHaveClass(
      "absolute",
      "bottom-4",
      "right-6",
    );
    expect(document.getElementById("settings-panel-updates")).not.toBeVisible();
    const appearance = within(screen.getByRole("tabpanel", { name: "外观" }));
    expect(
      appearance.getByRole("switch", { name: "默认软换行" }),
    ).toBeVisible();
    expect(appearance.getByLabelText("代码字号（px）")).toBeVisible();
    expect(appearance.getByLabelText("代码显示")).toBeVisible();
    for (const label of ["界面字号", "代码字号"]) {
      expect(
        appearance.getByRole("button", { name: "减小" + label }),
      ).toBeVisible();
      expect(
        appearance.getByRole("button", { name: "增大" + label }),
      ).toBeVisible();
    }
    await openTab("代码智能");
    const editor = within(screen.getByRole("tabpanel", { name: "代码智能" }));
    expect(
      editor.getByRole("switch", { name: "本地代码导航与全文搜索" }),
    ).toBeVisible();
    expect(editor.getByRole("button", { name: "管理索引" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(editor.getByRole("switch", { name: "本地自动保存" })).toBeVisible();
    expect(editor.queryByLabelText("代码显示")).toBeNull();
    expect(
      editor.queryByRole("switch", { name: "当前 SSH 项目自动保存" }),
    ).toBeNull();
    await openTab("更新");
    expect(screen.getByRole("tabpanel", { name: "更新" })).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "更新", level: 1 }),
    ).toBeVisible();
    expect(screen.getByText("界面语言")).not.toBeVisible();
    await openTab("外观");
    expect(screen.queryByLabelText("iCode 路径")).not.toBeInTheDocument();

    await openTab("Agent");
    expect(screen.getByRole("tab", { name: "Agent" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("会话 Agent")).toBeInTheDocument();

    await openTab("工具路径");
    expect(screen.getByRole("tab", { name: "工具路径" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByLabelText("iCode 路径")).not.toBeVisible();

    await openTab("会话与审批");
    expect(screen.getByText("审批默认模式")).toBeInTheDocument();
    expect(screen.getByLabelText("iCode 路径")).not.toBeVisible();
  });

  it("工具路径页不再有首版 CLI 的 uv / aaw 脚本设置，iCode 路径在 Agent 页保存", async () => {
    await renderSettingsPage();
    await openTab("工具路径");
    expect(screen.queryByLabelText("iCode 路径")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("uv 命令")).toBeNull();
    expect(screen.queryByLabelText("aaw 脚本路径")).toBeNull();
    await openTab("Agent");
    await userEvent.click(
      within(screen.getByLabelText("agent-iCode")).getByRole("button", {
        name: /^iCode/,
      }),
    );
    const input = screen.getByLabelText("iCode 路径");
    await userEvent.type(input, "X:/Program Files/icode.exe");
    expect(agentService.executableConfiguration("chrys")?.value).toBe(
      "X:/Program Files/icode.exe",
    );
  });

  it("按需挂载页签，切回和重复直达均保留本次编辑", async () => {
    const mounted = vi.fn();
    function DraftSettings({ active }: { readonly active: boolean }) {
      const [draft, setDraft] = useState("");
      useEffect(() => {
        mounted();
      }, []);
      return (
        <input
          aria-label="测试草稿"
          disabled={!active}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      );
    }
    const release = settingsWorkbench.register("settings", {
      id: "draft-test",
      label: "测试页签",
      Icon: () => null,
      View: DraftSettings,
    });
    try {
      await renderSettingsPage();
      expect(mounted).not.toHaveBeenCalled();
      await openTab("测试页签");
      await userEvent.type(screen.getByLabelText("测试草稿"), "draft");
      await openTab("外观");
      expect(screen.getByLabelText("测试草稿")).not.toBeVisible();
      act(() =>
        settingsWorkbench.navigation.getState().openSettingsTab("draft-test"),
      );
      expect(screen.getByLabelText("测试草稿")).toHaveValue("draft");
      await openTab("外观");
      act(() =>
        settingsWorkbench.navigation.getState().openSettingsTab("draft-test"),
      );
      expect(screen.getByLabelText("测试草稿")).toBeVisible();
      expect(mounted).toHaveBeenCalledOnce();
    } finally {
      act(release);
    }
  });

  it("页头显示自动保存，并能同时重置外观和其他设置", async () => {
    await renderSettingsPage();
    expect(screen.getByText("自动保存")).toBeInTheDocument();
    act(() => {
      settingsWorkbench.appearance.setTheme("warm");
      settingsWorkbench.appearance.setUiFontSize(20);
      projectPreferences.setApprovalMode("auto-allow");
      skillsService.setSourceDirectory("D:/skills");
    });
    const trigger = screen.getByRole("button", { name: "恢复默认设置" });
    await userEvent.click(trigger);
    const firstConfirm = screen.getByRole("alertdialog", {
      name: "恢复默认设置确认",
    });
    expect(firstConfirm).toHaveAttribute("aria-modal", "true");
    expect(
      within(firstConfirm).getByRole("button", { name: "取消" }),
    ).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(firstConfirm).not.toBeInTheDocument();
    expect(projectPreferences.getState().approvalMode).toBe("auto-allow");
    await userEvent.click(trigger);
    const confirm = screen.getByRole("alertdialog", {
      name: "恢复默认设置确认",
    });
    expect(confirm).toHaveTextContent(
      "界面语言、主题、玻璃效果、字号和文件树位置",
    );
    expect(confirm).toHaveTextContent("会话与审批偏好");
    expect(confirm).toHaveTextContent("Agent 选择、自定义 Agent 和 Agent 配置");
    expect(confirm).not.toHaveTextContent("uv / aaw 路径");
    await userEvent.click(
      within(confirm).getByRole("button", { name: "恢复默认" }),
    );
    expect(settingsWorkbench.appearance.getSnapshot()).toMatchObject({
      theme: "dark",
      uiFontSize: 14,
    });
    expect(screen.getByRole("spinbutton", { name: "界面字号" })).toHaveValue(
      14,
    );
    expect(projectPreferences.getState().approvalMode).toBe("ask");
    expect(skillsService.source.getSnapshot()).toBe("");
  });
});
