import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../helpers/workbenchOwner.ts";
import { mutableProjectForeground } from "../../helpers/foreground.ts";
import { ChatInput } from "../../../src/plugins/project/conversation/ui/ChatInput.tsx";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

// 网页测试宿主没有原生 MCP 配置。补齐项目端口，让生产的前台观察器发起核对。
vi.mock(
  import("../../../src/plugins/host/lifecycle/runtime.ts"),
  async (original) => {
    const host = await original();
    return {
      ...host,
      DesktopHost: class extends host.DesktopHost {
        constructor(...args: ConstructorParameters<typeof host.DesktopHost>) {
          super(...args);
          Object.assign(this, {
            mcp: { project: { sync: vi.fn(), confirm: vi.fn() } },
          });
        }
      },
    };
  },
);

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it.each([
  ["sdk", "Enter"],
  ["sdk", "发送按钮"],
  ["acp", "Enter"],
  ["acp", "发送按钮"],
] as const)(
  "V24 %s 通过%s发送普通消息，首发和续发只派发一次，SDK 不等待命令、模型或可选 MCP",
  async (mode, entry) => {
    const { runtime, request, open } = startSdkRuntime(mode);
    const isSdk = mode === "sdk";
    const promptMethod = isSdk ? "session.promptAsync" : "session/prompt";
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = request.getMockImplementation()!;
    const calls: { method: string; at: number }[] = [];
    request.mockImplementation(async (method, params) => {
      calls.push({ method, at: performance.now() });
      if (method === "mcp.status") {
        await delayed;
        return {};
      }
      if (["config.providers", "config.get", "command.list"].includes(method))
        await delayed;
      return original(method, params);
    });
    try {
      const { project, agents } = await runtime.ready;
      if (!isSdk)
        vi.spyOn(agents, "openTransport").mockImplementation(() => {
          const peer = standardAcpPeer();
          for (const method of ["session/new", "session/prompt"]) {
            const handler = peer.handlers.get(method)!;
            peer.handlers.set(method, (wire) => {
              calls.push({ method, at: performance.now() });
              return handler(wire);
            });
          }
          return Promise.resolve(peer.client);
        });
      const path = "D:/sdk-latency";
      project.projects.registerProject(path);
      project.projects.openWorkspace(path);
      const opened = performance.now();
      await project.sessions.openSession(path, { draft: true, forceNew: true });
      const ready = performance.now();
      const createMethod = isSdk ? "session.create" : "session/new";
      expect(calls.some(({ method }) => method === createMethod)).toBe(false);
      const store = mutableProjectForeground(project).session;
      expect(store.getState().activeSessionId).toBeNull();
      render(
        <ChatInput
          isAgentRunning={false}
          onSend={store.getState().sendPrompt}
          onEnqueue={store.getState().enqueuePrompt}
          onCancel={store.getState().requestCancel}
        />,
      );
      await act(async () => {});
      const input = screen.getByLabelText("消息输入框");
      const send = screen.getByRole("button", { name: "发送" });
      const times: number[] = [];
      let firstCall = 0;
      for (let i = 0; i < 31; i++) {
        if (isSdk && i <= 1)
          expect(
            project.sessions.getSessionMcp?.(path)?.getState().pending,
          ).toBe(true);
        fireEvent.change(input, { target: { value: "普通消息" + i } });
        const start = calls.length;
        const submitted = performance.now();
        if (entry === "Enter") fireEvent.keyDown(input, { key: "Enter" });
        else fireEvent.click(send);
        await act(async () => {});
        const batch = calls.slice(start);
        const prompts = batch.filter((c) => c.method === promptMethod);
        expect(
          prompts,
          JSON.stringify(batch.map((c) => c.method)),
        ).toHaveLength(1);
        if (!i) firstCall = batch[0]!.at - submitted;
        const elapsed = prompts[0]!.at - submitted;
        expect(elapsed).toBeLessThan(500);
        times.push(elapsed);
        expect(store.getState().isAgentRunning).toBe(false);
      }
      expect(calls.filter((c) => c.method === createMethod)).toHaveLength(1);
      if (isSdk) {
        for (const method of ["command.list", "config.providers", "config.get"])
          expect(calls.filter((c) => c.method === method)).toHaveLength(1);
        expect(calls.some(({ method }) => method === "mcp.status")).toBe(true);
        expect(project.sessions.getSessionMcp?.(path)?.getState().pending).toBe(
          true,
        );
        expect(open).toHaveBeenCalledOnce();
      } else expect(open).not.toHaveBeenCalled();
      console.info(
        mode,
        entry,
        "模拟宿主，毫秒",
        JSON.stringify({
          open: ready - opened,
          firstCall,
          firstPrompt: times.shift(),
          count: times.length,
          nextP50: times.sort((a, b) => a - b)[
            Math.ceil(times.length * 0.5) - 1
          ],
          nextP95: times[Math.ceil(times.length * 0.95) - 1],
        }),
      );
    } finally {
      release();
      cleanup();
      await runtime.shutdown();
    }
  },
);
