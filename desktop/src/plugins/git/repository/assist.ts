import type { Context } from "cordis";
import { sessionDomains } from "../../agentRuntime/service.ts";
export function gitAssistant(ctx: Context, paths: () => object) {
  return async (prompt: string, signal: AbortSignal) => {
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
      const stop = () => {
        void Promise.resolve(api.execution.stop()).catch(() => {});
        void close().catch(() => {});
      };
      try {
        signal.throwIfAborted();
        signal.addEventListener("abort", stop, { once: true });
        await api.connection.initialize();
        signal.throwIfAborted();
        await api.session.create(dir.text);
        signal.throwIfAborted();
        let output = "",
          tool = false;
        const unsubscribe = api.conversation.subscribe((e) => {
          if (e.type === "agent_message_chunk") output += e.text;
          if (e.type === "tool_call" || e.type === "tool_call_update") {
            tool = true;
            stop();
          }
        });
        try {
          const result = await api.conversation.send(prompt, {
            timeoutMs: 90000,
          });
          signal.throwIfAborted();
          if (tool || result.stopReason !== "end_turn")
            throw new Error("独立生成中止，禁止使用工具");
          return output;
        } finally {
          unsubscribe();
        }
      } finally {
        signal.removeEventListener("abort", stop);
        await close();
      }
    } finally {
      await git.action("", { kind: "assistWorkspace", release: dir.token });
    }
  };
}
