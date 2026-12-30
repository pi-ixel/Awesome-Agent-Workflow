import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentAdapters,
  type AgentAdapter,
} from "../../../src/plugins/agents/registry/registry.ts";
import {
  agentService,
  demoHost,
  openTab,
  projectService,
  renderSettingsPage,
  setupSettingsRuntime,
  switchAgentFixture,
} from "../../helpers/settingsPageFixture.tsx";

const row = (name: string) => within(screen.getByLabelText(`agent-${name}`));
/** 点单选圆点切换；点名称只看详情。 */
const switchTo = (name: string) =>
  userEvent.click(
    row(name).getByRole("button", { name: /^(切换到|当前使用)/ }),
  );
const openDetail = async (name: string) => {
  await userEvent.click(
    row(name).getByRole("button", { name: new RegExp(`^${name}`) }),
  );
  return within(screen.getByRole("region", { name: `${name} 详情` }));
};

// 首个用例在注册适配器后冷启动工作台，预留与接入方式测试相同的初始化时间。
it("renders another registered adapter's executable editor without ICode keys", async ({
  onTestFinished,
}) => {
  const setValue = vi.fn();
  const probe = vi.fn(async () => {});
  const adapter: AgentAdapter = {
    id: "test-configurable",
    displayName: "Test Worker",
    clientInfo: { name: "test" },
    notes: [],
    buildLaunch: () => ({
      command: ["test-worker", "--acp"],
      cwd: null,
      extraEnv: {},
    }),
    executableConfiguration: () => ({
      label: "Worker executable",
      placeholder: "worker",
      value: "worker-path",
      probing: false,
      setValue,
      probe,
    }),
  };
  const registry = agentAdapters as AgentAdapter[];
  registry.push(adapter);
  try {
    await setupSettingsRuntime(onTestFinished);
    await renderSettingsPage();
    await openTab("Agent");
    const detail = await openDetail("Test Worker");
    const input = screen.getByLabelText("Worker executable");
    expect(input).toHaveValue("worker-path");
    await userEvent.type(input, "x");
    expect(setValue).toHaveBeenCalledWith("worker-pathx");
    await userEvent.click(detail.getByRole("button", { name: "重新查找" }));
    expect(probe).toHaveBeenCalledOnce();
  } finally {
    registry.splice(registry.indexOf(adapter), 1);
  }
}, 30_000);

describe("SettingsPage（侧边 Tab 版）", () => {
  beforeEach(({ onTestFinished }) => setupSettingsRuntime(onTestFinished));

  it("allows another confirmed choice while preparing and ignores the older failure", async () => {
    const switching = switchAgentFixture;
    const original = switching.getMockImplementation()!;
    let fail!: (error: Error) => void;
    switching.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    try {
      await renderSettingsPage();
      await openTab("Agent");
      await switchTo("CodeAgent · ACP");
      await userEvent.click(screen.getByRole("button", { name: "确认切换" }));
      expect(
        screen.queryByRole("dialog", { name: "切换 Agent 确认" }),
      ).not.toBeInTheDocument();
      await switchTo("Codex");
      await userEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(screen.getByText(/正在准备 Agent/)).toBeInTheDocument();
      await switchTo("Codex");
      await userEvent.click(screen.getByRole("button", { name: "确认切换" }));
      fail(new Error("stale failure"));
      await waitFor(() =>
        expect(screen.queryByText(/正在准备 Agent/)).not.toBeInTheDocument(),
      );
      expect(screen.queryByText("stale failure")).not.toBeInTheDocument();
      expect(agentService.configuration.getState().activeAgentId).toBe("codex");
    } finally {
      fail?.(new Error("settled"));
      switching.mockImplementation(original);
    }
  });

  it("点行只看详情，点圆点确认后才切换；两个 CodeAgent 的路径可分别编辑", async () => {
    const check = vi.spyOn(agentService, "testConnection");
    await renderSettingsPage();
    await openTab("Agent");
    const acp = await openDetail("CodeAgent · ACP");
    expect(
      screen.queryByRole("dialog", { name: "切换 Agent 确认" }),
    ).toBeNull();
    await switchTo("CodeAgent · ACP");
    expect(agentService.configuration.getState().activeAgentId).toBe("chrys");
    const confirmation = screen.getByRole("dialog", {
      name: "切换 Agent 确认",
    });
    expect(confirmation).toHaveTextContent("运行中的任务会阻止切换");
    expect(
      within(confirmation).getByRole("button", { name: "取消" }),
    ).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(confirmation).not.toBeInTheDocument();
    expect(agentService.configuration.getState().activeAgentId).toBe("chrys");
    await switchTo("CodeAgent · ACP");
    await userEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(check).not.toHaveBeenCalled();
    expect(agentService.configuration.getState().activeAgentId).toBe(
      "codeagent",
    );
    expect(
      row("CodeAgent · ACP").getByRole("button", {
        name: /^(切换到|当前使用)/,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(acp.queryByRole("button", { name: "应用到当前连接" })).toBeNull();
    await userEvent.type(
      acp.getByLabelText("CodeAgent ACP 路径"),
      "X:/CodeAgent/codeagent.cmd",
    );
    expect(row("CodeAgent · ACP").getByText("路径待应用")).toBeVisible();
    await userEvent.click(acp.getByRole("button", { name: "应用到当前连接" }));
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    const sdk = await openDetail("CodeAgent · SDK");
    const sdkInput = sdk.getByLabelText("CodeAgent SDK 路径");
    expect(sdkInput).toHaveValue("");
    await userEvent.type(sdkInput, "Y:/SDK/codeagent.exe");
    expect(
      agentService.executableConfiguration("codeagent", "sdk"),
    ).toMatchObject({
      value: "Y:/SDK/codeagent.exe",
      appliedValue: "",
    });
    expect(
      agentService.executableConfiguration("codeagent", "acp"),
    ).toMatchObject({
      value: "X:/CodeAgent/codeagent.cmd",
      appliedValue: "",
    });
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    expect(
      row("CodeAgent · SDK").getByRole("button", {
        name: /^(切换到|当前使用)/,
      }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("CodeAgent 扫描结果只展示不写入，留空保留 PATH 模式", async () => {
    demoHost.addDir("G:/Code AgentCLI");
    await demoHost.writeTextFile("G:/Code AgentCLI/codeagent", "#!/bin/sh");
    await demoHost.writeTextFile("G:/Code AgentCLI/codeagent.cmd", "@echo off");
    demoHost.scriptCommand("where", ["codeagent"], {
      code: 0,
      stdout: "G:/Code AgentCLI/codeagent\nG:/Code AgentCLI/codeagent.cmd\n",
      stderr: "",
    });
    await renderSettingsPage();
    await openTab("Agent");
    const detail = await openDetail("CodeAgent · ACP");
    await userEvent.click(detail.getByRole("button", { name: "重新查找" }));
    expect(
      await detail.findByText("G:/Code AgentCLI/codeagent.cmd"),
    ).toBeVisible();
    expect(detail.getByLabelText("CodeAgent ACP 路径")).toHaveValue("");
    expect(
      agentService.executableConfiguration("codeagent", "acp")?.value,
    ).toBe("");
  });

  it("默认看当前在用的 Agent；自检报告只在点开时出现，不占版面", async () => {
    await renderSettingsPage();
    await openTab("Agent");
    expect(screen.getByText("会话 Agent")).toBeInTheDocument();
    expect(
      row("iCode").getByRole("button", { name: /^(切换到|当前使用)/ }),
    ).toHaveAttribute("aria-pressed", "true");
    const detail = within(screen.getByRole("region", { name: "iCode 详情" }));
    expect(detail.queryByRole("button", { name: "查看自检报告" })).toBeNull();
    act(() => projectService.projects.openWorkspace("D:/project"));
    await userEvent.click(detail.getByRole("button", { name: "协议自检" }));
    const open = await detail.findByRole("button", { name: "查看自检报告" });
    expect(screen.queryByRole("dialog", { name: "协议自检报告" })).toBeNull();
    await userEvent.click(open);
    const report = screen.getByRole("dialog", { name: "协议自检报告" });
    expect(
      within(report).getByRole("button", { name: "深度探查" }),
    ).toBeEnabled();
    await userEvent.click(within(report).getByRole("button", { name: "关闭" }));
    expect(report).not.toBeInTheDocument();
    // 添加表单默认收起，点标题的 + 才出现
    expect(screen.queryByLabelText("自定义 Agent 名称")).toBeNull();
  });

  it("本机扫描：where 命中 OpenCode 时列出发现行，确认后切换会话 Agent", async () => {
    demoHost.scriptCommand("where", ["opencode"], {
      code: 0,
      stdout: "C:/Users/demo/npm/opencode.exe\r\n",
      stderr: "",
    });
    await renderSettingsPage();
    await openTab("Agent");
    await screen.findByLabelText("agent-OpenCode");
    expect(row("OpenCode").getByText("本机发现")).toBeInTheDocument();
    await switchTo("OpenCode");
    expect(agentService.configuration.getState().activeAgentId).toBe("chrys");
    await userEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(agentService.configuration.getState().activeAgentId).toBe(
      "native-opencode",
    );
    expect(window.localStorage.getItem("aaw-desktop.settings.v1")).toContain(
      "native-opencode",
    );
    expect(
      row("OpenCode").getByRole("button", { name: /^(切换到|当前使用)/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("添加自定义 agent：入列、持久化、可删除（删除当前项回落内置）", async () => {
    await renderSettingsPage();
    await openTab("Agent");
    await userEvent.click(
      screen.getByRole("button", { name: "添加自定义 Agent" }),
    );
    await userEvent.type(
      screen.getByLabelText("自定义 Agent 名称"),
      "内网 Agent",
    );
    await userEvent.type(
      screen.getByLabelText("自定义 Agent 程序或路径"),
      "C:/Program Files/intranet/agent.exe",
    );
    await userEvent.type(screen.getByLabelText("自定义 Agent 启动参数"), "acp");
    const customAnswers = screen.getByRole("switch", {
      name: "支持自定义回答",
    });
    expect(customAnswers).not.toBeChecked();
    await userEvent.click(customAnswers);
    await userEvent.click(screen.getByRole("button", { name: "添加" }));

    // 添加后直接看它的详情；带空格的程序路径成组，不被拆开
    const detail = within(
      await screen.findByRole("region", { name: "内网 Agent 详情" }),
    );
    expect(agentService.configuration.getState().agents[0]?.command).toEqual([
      "C:/Program Files/intranet/agent.exe",
      "acp",
    ]);
    expect(agentService.configuration.getState().agents).toHaveLength(1);
    expect(
      agentService.configuration.getState().agents[0]?.supportsCustomAnswers,
    ).toBe(true);

    // 切到自定义项再删除：回落内置 iCode
    await switchTo("内网 Agent");
    await userEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(agentService.configuration.getState().activeAgentId).toBe(
      "custom-agent",
    );
    await userEvent.click(detail.getByRole("button", { name: "删除" }));
    await userEvent.click(detail.getByRole("button", { name: "确认删除" }));
    expect(agentService.configuration.getState().agents).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(agentService.configuration.getState().agents).toHaveLength(0);
    expect(agentService.configuration.getState().activeAgentId).toBe("chrys");
  });

  it("空名称 / 空命令的添加被拒并给出错误文案", async () => {
    await renderSettingsPage();
    await openTab("Agent");
    await userEvent.click(
      screen.getByRole("button", { name: "添加自定义 Agent" }),
    );
    // 名称留空：先报名称
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(await screen.findByText("名称不能为空")).toBeInTheDocument();
    // 名称合法、命令留空：报命令
    await userEvent.type(
      screen.getByLabelText("自定义 Agent 名称"),
      "内网 Agent",
    );
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(await screen.findByText("启动命令不能为空")).toBeInTheDocument();
    expect(agentService.configuration.getState().agents).toHaveLength(0);
  });

  it("没有项目时也能测试连接，并直接显示启动错误", async () => {
    await renderSettingsPage();
    await openTab("Agent");
    const detail = await openDetail("iCode");
    await userEvent.click(detail.getByRole("button", { name: "测试连接" }));
    expect(await detail.findByText(/启动进程失败/)).toBeInTheDocument();
  });

  it("只填 OpenCode 程序时补上 ACP 参数", async () => {
    await renderSettingsPage();
    await openTab("Agent");
    await userEvent.click(
      screen.getByRole("button", { name: "添加自定义 Agent" }),
    );
    await userEvent.type(
      screen.getByLabelText("自定义 Agent 名称"),
      "另一个 OpenCode",
    );
    await userEvent.type(
      screen.getByLabelText("自定义 Agent 程序或路径"),
      "opencode",
    );
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(agentService.configuration.getState().agents[0]?.command).toEqual([
      "opencode",
      "acp",
    ]);
    expect(screen.getByLabelText("自定义 Agent 启动参数")).toHaveValue("acp");
    const program = screen.getByLabelText("自定义 Agent 程序或路径");
    await userEvent.clear(program);
    await userEvent.type(program, "C:/Agent Tools/opencode.cmd");
    await userEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(agentService.configuration.getState().agents[0]?.command).toEqual([
      "C:/Agent Tools/opencode.cmd",
      "acp",
    ]);
  });
});
