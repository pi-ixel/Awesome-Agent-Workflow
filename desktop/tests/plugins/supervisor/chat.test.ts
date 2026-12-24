/** 页面中间的对话：借用应用的当前会话，被换走时换回来，离开时还回去。 */
import { createStore } from "zustand/vanilla";
import { afterEach, expect, it, vi } from "vitest";
import { createChat } from "../../../src/plugins/supervisor/chat/chat.ts";
import type {
  Segment,
  Thread,
  Threads,
  ThreadsState,
} from "../../../src/plugins/supervisor/threads/threads.ts";
import { createView } from "../../../src/plugins/supervisor/ui/view.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import { home, settle, web } from "./harness.ts";

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((close) => close()));

const segment = (sessionId: string): Segment => ({
  agentId: "agent",
  agentKey: "agent",
  sessionId,
  at: 1,
  reason: "",
  hasTalked: true,
});
const thread = (id: string, ...sessions: readonly string[]): Thread => ({
  id,
  title: id,
  segments: sessions.map(segment),
  updatedAt: 1,
});

function setup() {
  const workspace = createStore<{ activePath: string | null }>(() => ({
    activePath: web,
  }));
  const session = createStore<{ activeSessionId: string | null }>(() => ({
    activeSessionId: "mine",
  }));
  const state = createStore<ThreadsState>(() => ({
    threads: { main: thread("main", "s-1"), "m-1": thread("m-1", "s-2") },
    isLoaded: true,
    opening: [],
    errors: {},
    running: [],
    asking: [],
  }));
  const setForeground = (path: string, sessionId: string) => {
    workspace.setState({ activePath: path });
    session.setState({ activeSessionId: sessionId });
  };
  const openFromEntry = vi.fn((path: string, sessionId: string) => {
    setForeground(path, sessionId);
    return Promise.resolve();
  });
  const giveBack = vi.fn();
  const prefill = vi.fn();
  const view = createView(null);
  const saved = new Map<string, string>();
  const chat = createChat({
    project: {
      projects: { workspace },
      sessions: {
        openSessionFromEntry: openFromEntry,
        lendForeground: () => giveBack,
      },
      conversation: { foreground: { session } },
      drafts: { composer: { prefill } },
    } as unknown as ProjectService,
    storage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    },
    threads: {
      store: state,
      get: (id: string) => state.getState().threads[id],
      open: (id: string) =>
        Promise.resolve({
          workspacePath: home,
          agentKey: "agent",
          sessionId: state.getState().threads[id]!.segments.at(-1)!.sessionId,
        }),
    } as unknown as Threads,
    view,
    home: () => home,
    persist: () => {},
  });
  closing.push(() => chat.dispose());
  return { chat, view, state, setForeground, openFromEntry, giveBack };
}

it("进来时显示停在的那段对话，切换时跟着换，离开时还给项目", async () => {
  const { chat, view, openFromEntry, giveBack } = setup();
  const leave = chat.enter();
  await settle(0);
  expect(chat.store.getState().shown).toEqual({
    threadId: "main",
    sessionId: "s-1",
  });
  view.setState({ threadId: "m-1" });
  await settle(0);
  expect(openFromEntry).toHaveBeenLastCalledWith(home, "s-2", "agent");
  expect(chat.store.getState().shown?.sessionId).toBe("s-2");
  leave();
  expect(giveBack).toHaveBeenCalledOnce();
  expect(chat.store.getState().shown).toBeNull();
});

it("看着的对话换了一段，画面跟着换过去", async () => {
  const { chat, state } = setup();
  chat.enter();
  await settle(0);
  state.setState(({ threads }) => ({
    threads: { ...threads, main: thread("main", "s-1", "s-3") },
  }));
  await settle(0);
  expect(chat.store.getState().shown?.sessionId).toBe("s-3");
});

it("当前会话被别处换走时换回来；离开以后不再管", async () => {
  const { chat, setForeground, openFromEntry } = setup();
  const leave = chat.enter();
  await settle(0);
  expect(openFromEntry).toHaveBeenCalledTimes(1);
  setForeground(web, "mine");
  await settle(400);
  expect(openFromEntry).toHaveBeenCalledTimes(2);
  leave();
  setForeground(web, "mine");
  await settle(400);
  expect(openFromEntry).toHaveBeenCalledTimes(2);
});
