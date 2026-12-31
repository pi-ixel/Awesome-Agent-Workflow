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
  const prefill = vi.fn(() => true);
  /** 已经接上的对话；连 Agent 要等多久、送不送得到由用例定。 */
  const link = {
    ready: new Set<string>(),
    connected: Promise.resolve(),
    told: [] as string[],
    tellError: "",
  };
  const targetOf = (id: string) => ({
    workspacePath: home,
    agentKey: "agent",
    sessionId: state.getState().threads[id]!.segments.at(-1)!.sessionId,
  });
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
      ready: (id: string) => (link.ready.has(id) ? targetOf(id) : undefined),
      open: async (id: string) => {
        await link.connected;
        return targetOf(id);
      },
      tell: async (id: string, text: string) => {
        await link.connected;
        if (link.tellError) throw new Error(link.tellError);
        link.told.push(`${id}：${text}`);
      },
    } as unknown as Threads,
    view,
    home: () => home,
    persist: () => {},
  });
  closing.push(() => chat.dispose());
  return {
    chat,
    view,
    state,
    setForeground,
    openFromEntry,
    giveBack,
    prefill,
    link,
  };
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

/** 连接 Agent 一直等着，直到调用返回的函数。 */
function hold(link: { connected: Promise<void> }) {
  let connect = () => {};
  link.connected = new Promise((resolve) => {
    connect = resolve;
  });
  return () => connect();
}

it("已经接上的对话直接换过去，不等 Agent 再连一次", async () => {
  const { chat, view, link } = setup();
  chat.enter();
  await settle(0);
  link.ready.add("m-1");
  hold(link);
  view.setState({ threadId: "m-1" });
  await settle(0);
  expect(chat.store.getState().shown?.sessionId).toBe("s-2");
});

it("没接上时发的先收着，接上后按先后送到", async () => {
  const { chat, link } = setup();
  const connect = hold(link);
  chat.enter();
  const sent = [chat.sendSoon("main", "一"), chat.sendSoon("main", "二")];
  await settle(0);
  expect(chat.store.getState()).toMatchObject({
    shown: null,
    outbox: { main: ["一", "二"] },
  });
  connect();
  expect(await Promise.all(sent)).toEqual([true, true]);
  expect(link.told).toEqual(["main：一", "main：二"]);
  expect(chat.store.getState().outbox.main).toEqual([]);
});

it("没送到的字不丢：会话视图换上了就放回它的输入框，没换上由发的那边放回", async () => {
  const { chat, link, prefill } = setup();
  link.tellError = "连不上";
  expect(await chat.sendSoon("main", "还没进来")).toBe(false);
  expect(prefill).not.toHaveBeenCalled();
  chat.enter();
  await settle(0);
  expect(await chat.sendSoon("main", "已经换上")).toBe(true);
  expect(prefill).toHaveBeenCalledWith("已经换上");
  expect(chat.store.getState().outbox.main).toEqual([]);
});
