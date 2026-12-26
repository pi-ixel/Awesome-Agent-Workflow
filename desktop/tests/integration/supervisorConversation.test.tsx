import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { mutableProjectForeground } from "../helpers/foreground.ts";
import { mutableWorkspace } from "../helpers/workspace.ts";
import { createTestDesktopRuntime } from "../helpers/desktopRuntime.ts";
import { renderDesktopApp } from "../helpers/renderDesktopApp.tsx";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import * as webLinks from "../../src/shared/ui/markdown/webLinks.ts";

vi.mock("../../src/plugins/workbench/ui/StartupGate.tsx", () => ({
  StartupGate: ({ children }: { children: React.ReactNode }) => children,
}));

it("Supervisor 借用前台时只解析一份回复，归还后恢复原项目的草稿", async ({
  onTestFinished,
}) => {
  localStorage.clear();
  const path = "D:/dev/project";
  const home = "C:/data/supervisor";
  const runtime = createTestDesktopRuntime(
    {
      attachPreloading: () => () => {},
      close: () => Promise.resolve(),
      findSession: () => undefined,
      openPluginSession: ({ workspacePath }) =>
        Promise.resolve({
          workspacePath,
          agentKey: "test-agent",
          sessionId: "supervisor-chat",
        }),
      focusSession: (_path, activeSessionId) => {
        session.setState({ activeSessionId, items: [] });
        return true;
      },
    },
    undefined,
    (context) => {
      Object.assign(context.host, {
        supervisorLedger: {
          home: (id?: string) =>
            Promise.resolve(id ? `${home}/threads/${id}` : home),
          append: () => Promise.resolve(),
          read: () => Promise.resolve({ lines: [], hasMore: false }),
        },
      });
      return installDesktopWorkbench(context);
    },
  );
  onTestFinished(() => runtime.shutdown());
  const { project, workbench, account } = await runtime.ready;
  account.loginAsDev({ name: "测试用户", employeeId: "100001" });
  mutableWorkspace(project).setState({ activePath: path, selectedPath: path });
  const { session } = mutableProjectForeground(project);
  session.setState({ agentKey: "test-agent", activeSessionId: "original" });
  session.getState().bindSession({
    prompt: () => Promise.resolve({ stopReason: "end_turn" as const }),
    cancel: () => {},
  });
  const navigation = workbench.navigation.getState();
  navigation.openView("session", path);
  renderDesktopApp(workbench);
  const input = { name: "消息输入框" };
  fireEvent.change(await screen.findByRole("textbox", input), {
    target: { value: "项目草稿" },
  });

  act(() => navigation.openSidebar("supervisor"));
  const chat = within(await screen.findByRole("region", { name: "主对话" }));
  const composer = await chat.findByRole("textbox", input);
  expect(project.projects.workspace.getState().activePath).toBe(home);
  expect(composer).toHaveValue("");
  fireEvent.change(composer, { target: { value: "独立草稿" } });

  // 一条回复只有一个链接，首段、追加和转入思考封口时各解析一次，包含隐藏节点。
  const parsed = vi.spyOn(webLinks, "preserveWebLink");
  onTestFinished(() => {
    parsed.mockRestore();
  });
  for (const [type, text] of [
    ["agent_message_chunk", "[报告](https://example.test/)"],
    ["agent_message_chunk", " 已更新"],
    ["agent_thought_chunk", "检查中"],
  ] as const) {
    parsed.mockClear();
    act(() => {
      session
        .getState()
        .handleEvent({ type, sessionId: "supervisor-chat", text });
      session.getState().flushStreamingChunks();
    });
    expect(parsed).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[data-session-messages]")).toHaveLength(
      1,
    );
    expect(
      document.querySelectorAll('[data-item-kind="assistant"]'),
    ).toHaveLength(1);
  }
  expect(chat.getByRole("log", { name: "消息流" })).toHaveTextContent("已更新");

  act(() => navigation.openSidebar(null));
  expect(await screen.findByRole("textbox", input)).toHaveValue("项目草稿");
  expect(project.projects.workspace.getState().activePath).toBe(path);
  expect(session.getState().activeSessionId).toBe("original");
  expect(document.querySelectorAll("[data-session-messages]")).toHaveLength(1);
});
