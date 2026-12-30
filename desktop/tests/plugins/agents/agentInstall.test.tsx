import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cliAgentSettings } from "../../../src/plugins/agents/configuration/cliAgentSettings.ts";
import type { AgentSettingsData } from "../../../src/plugins/agents/configuration/types.ts";
import { forgetDiscoveredExecutables } from "../../../src/plugins/agents/launch/cliExecutable.ts";
import { AgentDetail } from "../../../src/plugins/agents/ui/AgentDetail.tsx";
import { rowStatus } from "../../../src/plugins/agents/ui/agentRows.ts";
import type {
  AgentInstallProgress,
  InstalledAgent,
} from "../../../src/plugins/host/types.ts";

const PROGRAM = "C:\\aaw\\agent-cli\\tool\\2.0.0\\tool.exe";

/** 一台什么都没装的机器，加上可控的安装过程。 */
function setup(authCode = 1) {
  let installed: InstalledAgent | null = null;
  let settle!: {
    readonly resolve: (value: InstalledAgent) => void;
    readonly reject: (cause: unknown) => void;
  };
  let auth = authCode;
  let report!: (progress: AgentInstallProgress) => void;
  const installs = {
    read: vi.fn(() => Promise.resolve(installed)),
    start: vi.fn(
      (_agent: string, onProgress: (progress: AgentInstallProgress) => void) =>
        new Promise<InstalledAgent>((resolve, reject) => {
          report = onProgress;
          settle = { resolve, reject };
        }),
    ),
    // 宿主取消时以字符串拒绝。
    cancel: vi.fn(() => {
      settle.reject("cancelled");
      return Promise.resolve();
    }),
    remove: vi.fn(() => {
      installed = null;
      return Promise.resolve();
    }),
    login: vi.fn(() => Promise.resolve()),
  };
  const commands = {
    runCommand: (program: string, args: readonly string[]) => {
      const isVersion = args[0] === "--version";
      if (args[0] === "logout") auth = 1;
      const isDone = isVersion || args[0] === "logout";
      const code = program !== PROGRAM ? 1 : isDone ? 0 : auth;
      return Promise.resolve({ code, stdout: "tool 2.0.0", stderr: "" });
    },
    pathExists: (path: string) => Promise.resolve(path === installed?.path),
    homeDir: () => Promise.resolve("C:\\Users\\me"),
    userDataDir: () => Promise.resolve(""),
    listDirNames: () => Promise.resolve([]),
    agentInstalls: installs,
  };
  const settings = cliAgentSettings({
    agentId: "tool",
    command: "tool",
    label: "Tool",
    knownLocations: [],
    installId: "tool",
    installSource: "官方发布页",
    loginArgs: ["login"],
    logoutArgs: ["logout"],
    describeAccount: () => "me@example.com",
    authArgs: ["status"],
    classifyAuth: ({ code }) =>
      code === 0 ? "authenticated" : code === 1 ? "unauthenticated" : "unknown",
    notFound: "本机没有找到 Tool",
  });
  const state: Record<string, AgentSettingsData> = {};
  const access = {
    getAgentSettings: () => ({ executablePath: "" }),
    setAgentSettings: () => {},
    getAgentSettingsState: (id: string) => state[id] ?? {},
    setAgentSettingsState: (id: string, patch: AgentSettingsData) => {
      state[id] = { ...state[id], ...patch };
    },
  };
  const view = () =>
    settings.executableConfiguration(access, {
      commands,
      signal: new AbortController().signal,
    });
  return {
    installs,
    view,
    probe: () => settings.probe(access, commands),
    report: (progress: AgentInstallProgress) => report(progress),
    fail: (cause: unknown) => settle.reject(cause),
    finish: () => {
      installed = { path: PROGRAM, version: "2.0.0" };
      settle.resolve(installed);
    },
  };
}

const rowOf = (configuration: ReturnType<ReturnType<typeof setup>["view"]>) =>
  ({
    key: "tool",
    agentId: "tool",
    name: "Tool",
    source: "builtin",
    command: "tool",
    isSelected: false,
    configuration,
  }) as const;

const renderDetail = (
  configuration: ReturnType<ReturnType<typeof setup>["view"]>,
) =>
  render(
    <AgentDetail
      row={rowOf(configuration)}
      isSwitching={false}
      diagnostics={{
        isBusy: false,
        hasProject: true,
        testConnection: () => {},
        runCheck: () => {},
        openReport: () => {},
      }}
      onEditPath={() => {}}
      onRescan={() => {}}
      onApply={() => {}}
    />,
  );

beforeEach(() => forgetDiscoveredExecutables());

describe("替用户安装命令行 Agent", () => {
  it("没装时给安装按钮和下载来源；下载时显示进度，能取消", async () => {
    const tool = setup();
    await tool.probe();
    const first = renderDetail(tool.view());
    expect(screen.getByText(/可从 官方发布页下载/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "安装" }));
    expect(tool.installs.start).toHaveBeenCalledWith(
      "tool",
      expect.any(Function),
    );
    first.unmount();

    tool.report({
      phase: "downloading",
      downloaded: 50 * 1024 * 1024,
      total: 200 * 1024 * 1024,
    });
    expect(rowStatus(rowOf(tool.view()))?.label).toBe("安装中");
    renderDetail(tool.view());
    expect(screen.getByText("50 / 200 MB")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "安装" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "取消安装" }));
    await vi.waitFor(() =>
      expect(tool.view().install?.progress).toBeUndefined(),
    );
    // 取消是用户自己要的，不当成错误。
    expect(tool.view().install?.error).toBeUndefined();
  });

  it("装好后直接认到它，可以登录、更新和卸载；卸载后回到未安装", async () => {
    const tool = setup();
    await tool.probe();
    const installing = tool.view().install!.start();
    tool.finish();
    await installing;
    expect(tool.view()).toMatchObject({
      detectedPath: PROGRAM,
      version: "2.0.0",
      from: "AAW 安装",
      account: { isLoggedIn: false },
    });

    await tool.view().account!.login!();
    expect(tool.installs.login).toHaveBeenCalledWith(PROGRAM, ["login"]);

    const updating = tool.view().install!.start();
    tool.finish();
    await updating;
    expect(tool.view().install?.message).toBe("已是最新版");

    await tool.view().install!.remove!();
    expect(tool.view().detectedPath).toBeUndefined();
    expect(tool.view().statusBadge?.label).toBe("未安装");
    expect(tool.view().install).toBeDefined();
  });

  it("安装失败时说明原因，可以直接重试", async () => {
    const tool = setup();
    await tool.probe();
    const installing = tool.view().install!.start();
    tool.fail("下载失败：连接超时");
    await installing;
    renderDetail(tool.view());
    expect(screen.getByRole("alert")).toHaveTextContent("下载失败：连接超时");
    expect(screen.getByRole("button", { name: "安装" })).toBeEnabled();
  });

  it("已登录时说明是哪个账户；退出前先确认并说明影响，退出后可以重新登录", async () => {
    const tool = setup(0);
    await tool.probe();
    const installing = tool.view().install!.start();
    tool.finish();
    await installing;
    const first = renderDetail(tool.view());
    expect(screen.getByText("已登录 · me@example.com")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "登录" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "退出登录" }));
    expect(screen.getByText(/也会一起退出/)).toBeInTheDocument();
    expect(tool.view().account?.isLoggedIn).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "确认退出登录" }));
    await vi.waitFor(() => expect(tool.view().account?.isLoggedIn).toBe(false));
    first.unmount();
    renderDetail(tool.view());
    expect(screen.getByRole("button", { name: "登录" })).toBeEnabled();
  });

  it("查不出登录状态时照实说，仍然可以登录", async () => {
    const tool = setup(7);
    await tool.probe();
    const installing = tool.view().install!.start();
    tool.finish();
    await installing;
    renderDetail(tool.view());
    expect(screen.getByText("没能确认是否已登录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeEnabled();
  });
});
