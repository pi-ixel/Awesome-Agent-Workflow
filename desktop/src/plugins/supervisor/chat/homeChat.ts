/**
 * Supervisor 页面上的对话：用应用的主会话，开在 Supervisor 自己的工作目录里。
 *
 * - 进入页面时借用应用的当前会话，打开上次那段（没有就新开一段），离开时还回去；
 * - 快捷指令只把提示词填进输入框，人看过、补充后再发；
 * - 只记上次看的是哪段，会话本身由应用保存。
 */
import { createStore } from "zustand/vanilla";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { HostStorage } from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import {
  DEFAULT_QUICK_ACTIONS,
  parseQuickActions,
  serializeQuickActions,
  type AssistantQuickAction,
} from "../ui/quickActions.ts";

/** 和原来看板对话的快捷指令同一份记录。 */
export const quickActionsKey = "aaw-desktop/task-board-assistant.v1";
const lastSessionKey = "aaw-desktop/supervisor-chat.v1";

export interface HomeChatState {
  /** Supervisor 的工作目录；还没准备好或桌面端外为空。 */
  readonly home: string | null;
  readonly error: string;
  readonly quickActions: readonly AssistantQuickAction[];
}

interface LastSession {
  readonly sessionId: string;
  readonly agentKey: string;
}

function parseLast(raw: string | null): LastSession | null {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (typeof value !== "object" || value === null) return null;
    const { sessionId, agentKey } = value as Record<string, unknown>;
    return typeof sessionId === "string" && typeof agentKey === "string"
      ? { sessionId, agentKey }
      : null;
  } catch {
    return null;
  }
}

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

export function createHomeChat(deps: {
  readonly project: ProjectService;
  readonly storage: HostStorage;
  readonly selectedAgentKey: () => string;
  readonly persist?: () => void;
}) {
  const { project, storage } = deps;
  const state = createStore<HomeChatState>(() => ({
    home: null,
    error: "",
    quickActions: parseQuickActions(storage.getItem(quickActionsKey)),
  }));

  const isShown = () => {
    const { home } = state.getState();
    const path = project.projects.workspace.getState().activePath;
    return home !== null && path !== null && pathKey(path) === pathKey(home);
  };

  const report = (cause: unknown) =>
    state.setState({ error: errorText(cause) });

  /** 新开一段对话。 */
  async function startNew(): Promise<void> {
    const { home } = state.getState();
    if (!home) return;
    state.setState({ error: "" });
    const result = await project.sessions.startNewSession(home);
    if (!result.ok) state.setState({ error: result.reason });
  }

  /** 在页面上打开 Supervisor 的一段对话；属于别的 Agent 时说明原因。 */
  async function open(session: {
    readonly sessionId: string;
    readonly agentKey?: string;
  }): Promise<void> {
    const { home } = state.getState();
    if (!home) throw new Error("Supervisor 当前不可用");
    state.setState({ error: "" });
    await project.sessions
      .openSessionFromEntry(home, session.sessionId, session.agentKey)
      .catch(async (cause: unknown) => {
        if (session.agentKey === undefined) throw cause;
        if (session.agentKey !== deps.selectedAgentKey())
          throw new Error("这段对话属于另一个 Agent，切换到它之后再打开");
        await project.sessions.openSessionFromEntry(home, session.sessionId);
      });
  }

  type Target = Parameters<typeof open>[0];
  let entered = false;
  let pending:
    | {
        readonly session: Target;
        readonly resolve: () => void;
        readonly reject: (cause: unknown) => void;
      }
    | undefined;

  /** 在页面上显示一段对话；页面还没打开时，等打开后显示这段而不是上次那段。 */
  function show(session: Target): Promise<void> {
    if (entered) return open(session);
    pending?.resolve();
    return new Promise((resolve, reject) => {
      pending = { session, resolve, reject };
    });
  }

  /** 页面打开时调用，返回离开时的收尾。 */
  function enter(): () => void {
    if (!state.getState().home) return () => {};
    const giveBack = project.sessions.lendForeground();
    let active = true;
    entered = true;
    const requested = pending;
    pending = undefined;
    void (async () => {
      if (requested) {
        await open(requested.session).then(
          requested.resolve,
          (cause: unknown) => {
            requested.reject(cause);
            report(cause);
          },
        );
      } else {
        const last = parseLast(storage.getItem(lastSessionKey));
        if (last) await open(last).catch(() => {});
      }
      if (!active || isShown()) return;
      // 页面很快又关掉（或重新挂载）时，被顶掉的那次不算出错。
      const result = await project.sessions.startNewSession(
        state.getState().home ?? "",
      );
      if (active && !result.ok) state.setState({ error: result.reason });
    })().catch((cause: unknown) => {
      if (active) report(cause);
    });
    const remember = () => {
      const { activeSessionId, agentKey } =
        project.conversation.foreground.session.getState();
      if (!isShown() || !activeSessionId || !agentKey) return;
      const raw = JSON.stringify({ sessionId: activeSessionId, agentKey });
      if (storage.getItem(lastSessionKey) === raw) return;
      storage.setItem(lastSessionKey, raw);
      deps.persist?.();
    };
    const stop = project.conversation.foreground.session.subscribe(remember);
    return () => {
      active = false;
      entered = false;
      stop();
      giveBack();
    };
  }

  function saveQuickActions(next: readonly AssistantQuickAction[]) {
    state.setState({ quickActions: next });
    storage.setItem(quickActionsKey, serializeQuickActions(next));
    deps.persist?.();
  }

  return {
    state,
    isShown,
    enter,
    startNew,
    show,
    /** 把快捷指令的提示词填进输入框。 */
    fill: (prompt: string) => project.drafts.composer.prefill(prompt),
    saveQuickAction: (input: {
      readonly id?: string;
      readonly label: string;
      readonly prompt: string;
    }) => {
      const label = input.label.trim();
      if (!label || !input.prompt.trim()) return;
      const current = state.getState().quickActions;
      const id =
        input.id ??
        `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: AssistantQuickAction = { id, label, prompt: input.prompt };
      saveQuickActions(
        current.some((item) => item.id === id)
          ? current.map((item) => (item.id === id ? entry : item))
          : [...current, entry],
      );
    },
    removeQuickAction: (id: string) =>
      saveQuickActions(
        state.getState().quickActions.filter((item) => item.id !== id),
      ),
    resetQuickActions: () => saveQuickActions(DEFAULT_QUICK_ACTIONS),
  };
}

export type HomeChat = ReturnType<typeof createHomeChat>;
