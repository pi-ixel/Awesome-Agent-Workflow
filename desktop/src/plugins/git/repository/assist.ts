import type { Context } from "cordis";
import { sessionDomains } from "../../agentRuntime/service.ts";
export type AgentPhase = "waiting" | "thinking" | "writing";
export interface InspectionOptions {
  kind: "inspection";
  onProgress: (phase: AgentPhase) => void;
}

const inspectionIdleMs = 5 * 60_000;

export function gitAssistant(ctx: Context, paths: () => object) {
  return async (
    prompt: string,
    signal: AbortSignal,
    inspection?: InspectionOptions,
  ) => {
    signal.throwIfAborted();
    const adapter = ctx.agents.resolve();
    const git = ctx.host.git;
    const runtime = ctx.agentRuntime;
    if (!adapter || !runtime.openIsolated || !git.action)
      throw new Error("当前 Agent 不支持独立任务");
    const dir = await git.action("", { kind: "assistWorkspace" });
    try {
      signal.throwIfAborted();
      const launch = {
        ...ctx.agents.buildLaunch(adapter, paths(), null),
        cwd: dir.text,
      };
      const lease = await runtime.openIsolated(adapter, launch, {
        requestTimeoutMs: 90000,
        onPermissionRequest: () => Promise.resolve({ outcome: "cancelled" }),
      });
      const api = sessionDomains(lease.session);
      let closing: Promise<void> | undefined;
      const close = () => (closing ??= Promise.resolve(lease.dispose()));
      let interrupt: ((error: Error) => void) | undefined;
      const stop = (reason: Error) => {
        interrupt?.(reason);
        try {
          api.execution.stop();
        } catch {
          // 连接已退出时仍需释放独立会话。
        }
        void close().catch(() => {});
      };
      const abort = () => stop(new DOMException("任务已停止", "AbortError"));
      let succeeded = false;
      try {
        signal.throwIfAborted();
        signal.addEventListener("abort", abort, { once: true });
        await api.connection.initialize();
        signal.throwIfAborted();
        await api.session.create(dir.text);
        signal.throwIfAborted();
        let output = "";
        let lastPlan = "";
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lastPhase: AgentPhase | undefined;
        let lastReport = 0;
        // 只对检视任务按实际进展续期。心跳、用量和空消息不能延长等待。
        function progress(phase: AgentPhase) {
          if (!inspection || signal.aborted) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            stop(new Error("Agent 连续 5 分钟未返回检视进度，请重试。"));
          }, inspectionIdleMs);
          const now = Date.now();
          if (phase !== lastPhase || now - lastReport >= 1000) {
            lastPhase = phase;
            lastReport = now;
            inspection.onProgress(phase);
          }
        }
        const unsubscribe = api.conversation.subscribe((e) => {
          if (e.type === "agent_message_chunk" && e.text) {
            output += e.text;
            if (e.text.trim()) progress("writing");
          }
          if (e.type === "agent_thought_chunk" && e.text.trim())
            progress("thinking");
          if (inspection && e.type === "plan" && e.entries.length) {
            const plan = JSON.stringify(e.entries);
            if (plan !== lastPlan) progress("thinking");
            lastPlan = plan;
          }
          if (e.type === "tool_call" || e.type === "tool_call_update") {
            stop(new Error("独立生成中止，禁止使用工具"));
          }
        });
        try {
          const interrupted = new Promise<never>((_, reject) => {
            interrupt = reject;
          });
          progress("waiting");
          const result = await Promise.race([
            interrupted,
            inspection
              ? api.conversation.send(prompt)
              : api.conversation.send(prompt, { timeoutMs: 90000 }),
          ]);
          signal.throwIfAborted();
          if (result.stopReason !== "end_turn")
            throw new Error("独立生成中止，禁止使用工具");
          succeeded = true;
          return output;
        } finally {
          clearTimeout(timer);
          unsubscribe();
        }
      } finally {
        signal.removeEventListener("abort", abort);
        // 取消导致连接退出时，不能让清理异常覆盖真正的检视失败原因。
        if (succeeded) await close();
        else await close().catch(() => {});
      }
    } finally {
      await git.action("", { kind: "assistWorkspace", release: dir.token });
    }
  };
}
