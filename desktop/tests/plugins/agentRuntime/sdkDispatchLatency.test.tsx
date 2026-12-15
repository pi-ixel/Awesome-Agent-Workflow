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

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it.each(["Enter", "发送按钮"])(
  "SDK 通过%s发送普通消息，首发和续发都不等待命令或模型清单",
  async (entry) => {
    const { runtime, request, open } = startSdkRuntime("sdk");
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = request.getMockImplementation()!;
    const calls: { method: string; at: number }[] = [];
    request.mockImplementation(async (method, params) => {
      calls.push({ method, at: performance.now() });
      if (method === "provider.list" || method === "command.list")
        await delayed;
      return original(method, params);
    });
    try {
      const { project } = await runtime.ready;
      const path = "D:/sdk-latency";
      project.projects.registerProject(path);
      const opened = performance.now();
      await project.sessions.openSession(path, { draft: true, forceNew: true });
      const ready = performance.now();
      expect(open).toHaveBeenCalledOnce();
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
        fireEvent.change(input, { target: { value: "普通消息" + i } });
        const start = calls.length;
        const submitted = performance.now();
        if (entry === "Enter") fireEvent.keyDown(input, { key: "Enter" });
        else fireEvent.click(send);
        await act(async () => {});
        const batch = calls.slice(start);
        const prompts = batch.filter((c) => c.method === "session.promptAsync");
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
      expect(calls.filter((c) => c.method === "session.create")).toHaveLength(
        1,
      );
      expect(calls.filter((c) => c.method === "command.list")).toHaveLength(1);
      expect(calls.filter((c) => c.method === "provider.list")).toHaveLength(1);
      console.info(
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
