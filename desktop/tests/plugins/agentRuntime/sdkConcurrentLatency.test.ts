import "../../helpers/workbenchOwner.ts";
import { afterEach, expect, it, vi } from "vitest";
import {
  resourceDomains,
  sessionDomains,
} from "../../../src/plugins/agentRuntime/service.ts";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import { mergedReply, sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import * as indexes from "../../../src/plugins/project/sessions/sessionIndexes.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const directory = "D:/sdk-latency";
// 日常回归只看调用顺序。完整采样需要连续在同一个测试进程中重启运行时。
const rounds = import.meta.env.VITE_AAW_RUNTIME_PERF === "1" ? 30 : 1;

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function metrics() {
  const groups = new Map<string, number[]>();
  return {
    add(name: string, elapsed: number) {
      const values = groups.get(name) ?? [];
      values.push(elapsed);
      groups.set(name, values);
    },
    report() {
      return Object.fromEntries(
        [...groups].map(([name, values]) => {
          values.sort((a, b) => a - b);
          const count = values.length;
          return [
            name,
            {
              count,
              p50: values[Math.ceil(count * 0.5) - 1],
              p95: values[Math.ceil(count * 0.95) - 1],
            },
          ];
        }),
      );
    },
  };
}

function seed(ids: string[]) {
  // 网页测试宿主没有原生会话表，注入同形状的只读初始快照，沿用真实索引和排序逻辑。
  const create = indexes.createProjectSessionIndexes;
  vi.spyOn(indexes, "createProjectSessionIndexes").mockImplementation(
    (storage, logger) =>
      create(storage, logger, {
        conflicts: [],
        records: ids.map((sessionId) => ({
          agentId: "codeagent",
          project: directory,
          sessionId,
          title: sessionId,
          metadata: {
            runtimeId: "sdk",
            archive: null,
            unread: false,
            cwd: null,
          },
        })),
      }),
  );
}

it.each([1, 2, 4])(
  "V24 %i 路同项目恢复和发送复用 SDK，慢清单不挡本地列表，迟到用量不挡就绪发送",
  async (count) => {
    const ids = Array.from({ length: count }, (_, i) => "history-" + i);
    const times = metrics();
    seed(ids);
    for (let i = 0; i < rounds; i++) {
      const started = performance.now();
      const f = startSdkRuntime("sdk");
      const original = f.request.getMockImplementation()!;
      const listing = gate();
      const delayed = gate();
      let catalogs = gate();
      const dispatches = new Map<string, number>();
      const responses = new Map<string, number>();
      const calls = (method: string) =>
        f.request.mock.calls.filter(([m]) => m === method);
      const historical = (sessionID: string) => ({
        ...mergedReply(sessionID, "reply", "历史").info,
        parentID: "user",
      });
      f.request.mockImplementation(async (method, params) => {
        const sessionID = String(params.sessionID);
        if (method === "session.list") listing.release();
        if (method === "session.list") await delayed.wait;
        if (["config.providers", "config.get", "command.list"].includes(method))
          await catalogs.wait;
        if (method === "session.messages") {
          return sdkMessagePage([
            {
              info: { sessionID, id: "user", role: "user" },
              parts: [{ id: "u", type: "text", text: "问题" }],
            },
            {
              ...mergedReply(sessionID, "reply", "历史"),
              info: historical(sessionID),
            },
          ]);
        }
        if (method === "session.promptAsync") {
          dispatches.set(sessionID, performance.now());
          return;
        }
        return original(method, params);
      });
      try {
        const { project, agentRuntime } = await f.runtime.ready;
        const { sessions } = project;
        const refresh = sessions.preloadSessionList(directory, true);
        const catalog = sessions.catalog.getState();
        const local = Object.values(catalog.sessionsByPath).flat();
        times.add("local", performance.now() - started);
        expect(local.map((row) => row.title).sort()).toEqual(ids);
        await listing.wait;
        const repeated = performance.now();
        const warmList = sessions.preloadSessionList(directory);
        const cached = Object.values(
          sessions.catalog.getState().sessionsByPath,
        ).flat();
        times.add("warmLocal", performance.now() - repeated);
        expect(cached.map((row) => row.title).sort()).toEqual(ids);
        const { execution } = resourceDomains(agentRuntime.protocol);
        for (const phase of ["cold", "warm"]) {
          catalogs = gate();
          const opening = performance.now();
          const ports = await Promise.all(
            ids.map(() =>
              execution.acquire(catalog.agentKey!, {
                project: { id: directory, path: directory },
              }),
            ),
          );
          const apis = ports.map(sessionDomains);
          const usage: string[] = [];
          const history: string[] = [];
          const stop = apis.map((api) =>
            api.conversation.subscribe((event) => {
              if (
                event.type === "message_usage" &&
                event.userMessageId === "user"
              )
                usage.push(event.sessionId);
              if (event.type !== "agent_message_chunk") return;
              if (event.text === "历史") {
                times.add(phase + "History", performance.now() - opening);
                history.push(event.sessionId);
              }
              if (event.text === "首段")
                responses.set(event.sessionId, performance.now());
            }),
          );
          try {
            const loaded = Promise.all(
              apis.map(async (api, j) => {
                await api.connection.initialize();
                await api.session.load(ids[j]!, directory);
              }),
            );
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(history.sort()).toEqual(ids);
            expect(usage).toEqual([]);
            // 显式打开用模型清单核对已有绑定，先等其就绪，再挂起一次真正的刷新。
            catalogs.release();
            await loaded;
            catalogs = gate();
            const prior = calls("config.providers").length;
            const refreshing = Promise.all(
              apis.map((api) => api.model.refresh!(directory)),
            );
            const before = calls("session.promptAsync").length;
            const batch = performance.now();
            const deliveries = apis.map((api) =>
              api.conversation.send("普通消息"),
            );
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect([...dispatches.keys()].sort()).toEqual(ids);
            expect(calls("session.promptAsync")).toHaveLength(before + count);
            expect(calls("config.providers").length).toBeGreaterThan(prior);
            for (const sessionID of ids) {
              times.add(phase + "Dispatch", dispatches.get(sessionID)! - batch);
              f.emitSdk("session.status", {
                sessionID,
                status: { type: "busy" },
              });
              const received = performance.now();
              f.emitSdk("message.part.updated", {
                sessionID,
                part: {
                  id: "p",
                  messageID: "next",
                  type: "text",
                  text: "首段",
                },
              });
              expect(responses.has(sessionID)).toBe(true);
              times.add(phase + "Chunk", responses.get(sessionID)! - received);
              times.add(
                phase + "SimulatedWait",
                received - dispatches.get(sessionID)!,
              );
              times.add(phase + "First", responses.get(sessionID)! - batch);
              f.emitSdk("session.status", {
                sessionID,
                status: { type: "idle" },
              });
            }
            await Promise.all(deliveries);
            dispatches.clear();
            responses.clear();
            // 补报旧消息的 token 分项只能写回原轮次，不能阻挡新消息。
            for (const sessionID of ids)
              f.emitSdk("message.updated", {
                sessionID,
                info: {
                  ...historical(sessionID),
                  tokens: { input_tokens: 12, output_tokens: 3 },
                },
              });
            expect(usage.sort()).toEqual(ids);
            catalogs.release();
            await refreshing;
          } finally {
            catalogs.release();
            for (const off of stop) off();
            await Promise.all(ports.map((port) => execution.release(port)));
          }
        }
        expect(calls("session.create")).toHaveLength(0);
        expect(calls("session.promptAsync")).toHaveLength(count * 2);
        expect(calls("session.messages")).toHaveLength(count * 2);
        expect(calls("session.list")).toHaveLength(1);
        expect(f.open).toHaveBeenCalledOnce();
        expect(f.subscribe).toHaveBeenCalledTimes(2);
        expect(f.stop).toHaveBeenCalledTimes(2);
        delayed.release();
        await Promise.all([refresh, warmList]);
        expect(
          agentRuntime.diagnostics().find((d) => d.provider === "sdk"),
        ).toMatchObject({ running: 0, sessions: 0, subscriptions: 0 });
      } finally {
        catalogs.release();
        delayed.release();
        await f.runtime.shutdown();
      }
      expect(f.close).toHaveBeenCalledOnce();
    }
    if (rounds > 1)
      console.info(
        "V24 SDK",
        count,
        "路，模拟宿主，毫秒",
        JSON.stringify(times.report()),
      );
  },
  rounds === 1 ? 5_000 : 30_000,
);
