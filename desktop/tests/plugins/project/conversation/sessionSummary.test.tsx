import { sdkMessagePage } from "../../../helpers/sdkMessagePage.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestProjectWorkbench } from "../../../helpers/projectWorkbench.tsx";
import { createTestWorkspace } from "../../../helpers/workspace.ts";
import { createProjectForeground } from "../../../../src/plugins/project/conversation/foreground.ts";
import { attachSessionViews } from "../../../../src/plugins/project/conversation/projection.ts";
import { ContextRing } from "../../../../src/plugins/project/conversation/ui/InputStatusBar.tsx";
import { SessionStatusOverlay } from "../../../../src/plugins/project/conversation/ui/SessionStatusOverlay.tsx";
import { SdkSession } from "../../../../src/plugins/codeagentSdk/sessions/session.ts";

afterEach(cleanup);

const directory = "D:/session-summary";
const budget = {
  session_id: "s",
  token_budget: { used: 200, available: 1000 },
};
const files = [
  {
    file: "src/main.ts",
    status: "modified",
    additions: 3,
    deletions: 0,
    patch: "private patch",
  },
  { file: "notes.txt", status: "untracked" },
];

async function setup(overrides: Record<string, () => unknown> = {}) {
  const responses: Record<string, () => unknown> = {
    "session.get": () => ({ id: "s", directory }),
    "session.messages": () => sdkMessagePage(),
    "session.status": () => ({ s: { type: "idle" } }),
    "session.context": () => budget,
    "session.diff": () => files,
    ...overrides,
  };
  const request = vi.fn((method: string) =>
    Promise.resolve(responses[method]?.() ?? []),
  );
  const port = new SdkSession({
    request,
    subscribe: () => Promise.resolve(() => {}),
  });
  const foreground = createProjectForeground();
  const { session, approval, runtime } = foreground.view;
  const detach = attachSessionViews(port, session, approval, runtime);
  session.setState({ activeSessionId: "s", isConnecting: false });
  session.getState().beginOpenSession("s");
  await port.loadSession("s", directory);
  expect(request).not.toHaveBeenCalledWith(
    "session.context",
    expect.anything(),
  );
  expect(request).not.toHaveBeenCalledWith("session.diff", expect.anything());
  session.getState().endOpenSession("s");
  return {
    request,
    session,
    runtime,
    foreground,
    dispose() {
      detach();
      foreground.dispose();
      return port.closeSession();
    },
  };
}

it("打开会话后读取上下文与会话文件摘要，不将补丁写入可撤销的轮次快照", async ({
  onTestFinished,
}) => {
  const f = await setup();
  onTestFinished(() => f.dispose());
  const workspace = createTestWorkspace();
  workspace.setState({ activePath: directory });
  const workbench = createTestProjectWorkbench({
    projects: { workspace },
    conversation: { foreground: f.foreground.snapshot },
  });
  onTestFinished(() => workbench.dispose());
  render(
    <SessionStatusOverlay project={directory} enabled>
      <ContextRing />
    </SessionStatusOverlay>,
    { wrapper: workbench.Wrapper },
  );
  const list = await screen.findByRole("list", { name: "会话文件变更" });
  expect(list).toHaveTextContent("修改src/main.ts+3−0");
  expect(within(list).getAllByRole("listitem")[1]).toHaveTextContent(
    /^未跟踪notes.txt$/,
  );
  expect(f.request).toHaveBeenCalledWith("session.context", {
    directory,
    sessionID: "s",
  });
  expect(f.request).toHaveBeenCalledWith("session.diff", { sessionID: "s" });
  expect(f.session.getState().turnChanges).toBeUndefined();
  expect(JSON.stringify(f.session.getState().sessionChanges)).not.toContain(
    "private patch",
  );
  fireEvent.focus(screen.getByRole("button", { name: "上下文用量" }));
  expect(
    screen.getByRole("progressbar", { name: "上下文占用" }),
  ).toHaveAttribute("aria-valuenow", "20");
  act(() => workspace.setState({ activePath: "D:/different" }));
  expect(screen.queryByRole("list", { name: "会话文件变更" })).toBeNull();
});

it("新一轮开始后作废旧请求，轮末只刷新文件摘要，保留实时上报的用量", async ({
  onTestFinished,
}) => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let reads = 0;
  const f = await setup({
    "session.context": () => gate.then(() => budget),
    "session.diff": () =>
      ++reads === 1
        ? gate.then(() => files)
        : [{ file: "next.txt", status: "added" }],
  });
  onTestFinished(() => f.dispose());
  f.session.setState({ isAgentRunning: true });
  f.runtime.getState().handleSessionEvent({
    type: "usage_update",
    sessionId: "s",
    contextUsed: 400,
    contextSize: 1000,
  });
  f.session.setState({ isAgentRunning: false });
  await vi.waitFor(() =>
    expect(f.session.getState().sessionChanges?.files[0]?.file).toBe(
      "next.txt",
    ),
  );
  resume();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.session.getState().sessionChanges?.files[0]?.file).toBe("next.txt");
  expect(f.runtime.getState().usage?.contextUsed).toBe(400);
  expect(
    f.request.mock.calls.filter(([method]) => method === "session.context"),
  ).toHaveLength(1);
  expect(reads).toBe(2);
});

it("切换期间不显示迟到内容，扩展读取失败不触发恢复或写请求", async ({
  onTestFinished,
}) => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const f = await setup({
    "session.context": () => Promise.reject(new Error("not supported")),
    "session.diff": () => gate.then(() => files),
  });
  onTestFinished(() => f.dispose());
  f.session.getState().beginOpenSession("another");
  resume();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.session.getState().sessionChanges).toBeUndefined();
  expect(f.session.getState().connectionFailure).toBeNull();
  expect(f.runtime.getState().usage).toBeNull();
  expect(
    f.request.mock.calls
      .map(([name]) => name)
      .filter(
        (name) =>
          ![
            "session.get",
            "session.status",
            "permission.list",
            "question.list",
            "session.messages",
            "config.providers",
            "config.get",
            "global.config.get",
            "command.list",
            "session.context",
            "session.diff",
          ].includes(name),
      ),
  ).toEqual([]);
});
