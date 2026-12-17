import type { SessionRuntime } from "../conversation/SessionRuntime.ts";
import type { ChooseDraft } from "../types.ts";
import { managedProjectStorage } from "../lifecycle/persistence.ts";
import { flushTextDrafts } from "../composer/draftStore.ts";
import {
  draftPreview,
  notifyDraftSelected,
  type RuntimeDraft,
} from "../composer/runtimeDraft.ts";

type Activation =
  | { kind: "ready" }
  | {
      kind: "conflict";
      token: string;
      current: RuntimeDraft;
      target: RuntimeDraft;
    }
  | { kind: "selected"; draft: RuntimeDraft; undo: string };

export interface DraftSwitch {
  chooseDraft?: ChooseDraft;
  checkCurrent: () => void;
  flushImages?: () => Promise<void>;
  afterCommit: Array<() => void>;
}

// 只有完成过空白草稿激活的连接才能登记创建回执。ACP 直接新建、预热等
// 路径没有待转正的草稿，不能沿用该项目上一次 SDK 的回执。
const drafts = new WeakMap<SessionRuntime, SessionRuntime["session"]>();
export async function activateRuntimeStore(
  runtime: SessionRuntime,
  sessionId: string | null,
  mode = runtime.session.runtimeId ?? "acp",
  created = false,
  handoff?: DraftSwitch,
  undo?: string,
) {
  const storage = managedProjectStorage();
  if (
    !runtime.adapter.runtimeStores?.includes(mode) ||
    runtime.ephemeral ||
    !storage?.available()
  )
    return;
  const request = async (decision?: { token: string; useTarget: boolean }) => {
    if (runtime.disposed) throw new Error("不能交接已关闭会话的草稿");
    await handoff?.flushImages?.();
    flushTextDrafts();
    await storage.flush();
    const failure = storage.configurationError() || storage.conversationError();
    if (failure) throw new Error(failure);
    handoff?.checkCurrent();
    return storage.request<Activation>("session_runtime_activate", {
      agentId: runtime.adapter.id,
      project: runtime.workspacePath,
      sessionId,
      mode,
      created:
        created &&
        drafts.has(runtime) &&
        drafts.get(runtime) === runtime.session,
      decision,
    });
  };
  let result = await request(
    undo ? { token: undo, useTarget: true } : undefined,
  );
  if (result?.kind === "conflict") {
    if (!handoff?.chooseDraft)
      throw new Error("两侧的草稿已保留，请在 Agent 设置中切换并选择草稿");
    const choice = await handoff.chooseDraft({
      project: runtime.workspacePath,
      sessionId,
      current: draftPreview(result.current),
      target: draftPreview(result.target),
    });
    if (choice === "cancel") throw new Error("已取消切换，两份草稿均已保留");
    result = await request({
      token: result.token,
      useTarget: choice === "target",
    });
  }
  if (result?.kind === "conflict") throw new Error("草稿已更新，请重新切换");
  if (sessionId === null) drafts.set(runtime, runtime.session);
  else if (created) drafts.delete(runtime);
  if (result?.kind === "selected" && handoff) {
    const { draft } = result;
    handoff.afterCommit.push(() => {
      storage.adoptConversationDraft?.(draft.text);
      notifyDraftSelected(draft);
    });
    return result.undo;
  }
}
