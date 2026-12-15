import type { SessionRuntime } from "../conversation/SessionRuntime.ts";
import { managedProjectStorage } from "../lifecycle/persistence.ts";
import { flushTextDrafts } from "../composer/draftStore.ts";

// 归属取自建立连接时绑定的运行方式，避免迟到的回执使用刚切换过去的设置。
export async function activateRuntimeStore(
  runtime: SessionRuntime,
  sessionId: string | null,
  mode = runtime.session.runtimeId ?? "acp",
  created = false,
) {
  const storage = managedProjectStorage();
  if (
    !runtime.adapter.runtimeStores?.includes(mode) ||
    runtime.ephemeral ||
    !storage?.available()
  )
    return;
  if (runtime.disposed) throw new Error("不能交接已关闭会话的草稿");
  flushTextDrafts();
  await storage.flushConfiguration?.();
  const failure = storage.configurationError?.();
  if (failure) throw new Error(failure);
  await storage.request("session_runtime_activate", {
    agentId: runtime.adapter.id,
    project: runtime.workspacePath,
    sessionId,
    mode,
    created,
  });
}
