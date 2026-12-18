/** Supervisor 页面上的对话：借用应用的当前会话，打开它自己的那段，离开时还回去。 */
import { createStore } from "zustand/vanilla";
import { expect, it, vi } from "vitest";
import { createHomeChat } from "../../../src/plugins/supervisor/chat/homeChat.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import { settle } from "./harness.ts";

const home = "C:/data/supervisor";

function setup(saved?: { sessionId: string; agentKey: string }) {
  const storage = new Map<string, string>();
  if (saved)
    storage.set("aaw-desktop/supervisor-chat.v1", JSON.stringify(saved));
  const workspace = createStore(() => ({ activePath: "D:/repo" }));
  const foreground = createStore(() => ({
    activeSessionId: "p1",
    agentKey: "agent",
  }));
  const giveBack = vi.fn();
  const show = (sessionId: string) => {
    workspace.setState({ activePath: home });
    foreground.setState({ activeSessionId: sessionId });
  };
  const openSessionFromEntry = vi.fn((_path: string, sessionId: string) => {
    if (sessionId !== "gone") show(sessionId);
    return Promise.resolve();
  });
  const startNewSession = vi.fn(() => {
    show("new");
    return Promise.resolve({ ok: true as const });
  });
  const prefill = vi.fn(() => true);
  const project = {
    projects: { workspace },
    sessions: {
      lendForeground: () => giveBack,
      openSessionFromEntry,
      startNewSession,
    },
    conversation: { foreground: { session: foreground } },
    drafts: { composer: { prefill } },
  } as unknown as ProjectService;
  const chat = createHomeChat({
    project,
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    selectedAgentKey: () => "agent",
  });
  chat.state.setState({ home });
  return {
    chat,
    storage,
    giveBack,
    openSessionFromEntry,
    startNewSession,
    prefill,
  };
}

it("进入页面打开上次那段，记下正在看的，离开时还回去", async () => {
  const test = setup({ sessionId: "h1", agentKey: "agent" });
  const leave = test.chat.enter();
  await settle();
  expect(test.openSessionFromEntry).toHaveBeenCalledWith(home, "h1", "agent");
  expect(test.startNewSession).not.toHaveBeenCalled();
  await test.chat.startNew();
  expect(
    JSON.parse(test.storage.get("aaw-desktop/supervisor-chat.v1")!),
  ).toEqual({ sessionId: "new", agentKey: "agent" });
  leave();
  expect(test.giveBack).toHaveBeenCalledTimes(1);
});

it("上次那段打不开时新开一段", async () => {
  const test = setup({ sessionId: "gone", agentKey: "agent" });
  test.chat.enter();
  await settle();
  expect(test.startNewSession).toHaveBeenCalledWith(home);
});

it("页面还没打开时要看的那段，打开后显示它而不是上次那段", async () => {
  const test = setup({ sessionId: "h1", agentKey: "agent" });
  const shown = test.chat.show({ sessionId: "run-1", agentKey: "agent" });
  test.chat.enter();
  await shown;
  expect(test.openSessionFromEntry).toHaveBeenCalledTimes(1);
  expect(test.openSessionFromEntry).toHaveBeenCalledWith(
    home,
    "run-1",
    "agent",
  );
});

it("快捷指令只填进输入框", () => {
  const test = setup();
  test.chat.fill("写日报");
  expect(test.prefill).toHaveBeenCalledWith("写日报");
});
