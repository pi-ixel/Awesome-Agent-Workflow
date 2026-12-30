import type { StoreApi } from "zustand";
import { editorFields, type EditorContext } from "./editorContext.ts";
import { blockedEditorReplay } from "./editorReplay.ts";
import type {
  ContentBlock,
  StopReason,
} from "../../../contracts/agent/session.ts";
import type {
  SendOptions,
  SessionBinding,
  SessionStoreState,
} from "./sessionStore.ts";
import { isSteerOutboxEntry, queuedSkillOptions } from "./queuedPrompt.ts";
import type { QueuedPrompt } from "./types.ts";
import {
  appendPromptSkillReferences,
  type PromptSkillReference,
} from "../composer/skillReferences.ts";

export const STEER_AFTER_CANCEL_DELAY_MS = 1_000;
export const STEER_WAIT_LIMIT_MS = 30_000;
type Intent = {
  id: string;
  originalId?: string;
  binding: SessionBinding;
  sessionId: string;
  scope: string;
  paused: boolean;
  revision: number;
  ready: boolean;
  saving?: boolean;
  cancelRequestedAt?: number;
  finishing: boolean;
  attempted?: boolean;
  retried?: true;
  firstProgress?: true;
  outcome?: StopReason;
  timer?: ReturnType<typeof setTimeout>;
  /** 认领已有的排队消息：发送前保持普通排队消息的身份，中断后留在原位。 */
  adopted?: true;
  /** 作为独立的一轮发出，信息流里不标「补充」：立即发送的两个入口。 */
  ownTurn?: true;
};
type TurnFlags = Pick<Intent, "adopted" | "ownTurn">;
type InterruptedSteer = Pick<Intent, "id" | "sessionId" | "scope"> & TurnFlags;
const turnFlags = (intent: TurnFlags): TurnFlags => ({
  ...(intent.adopted ? { adopted: intent.adopted } : {}),
  ...(intent.ownTurn ? { ownTurn: intent.ownTurn } : {}),
});

/** Durable outbox plus an operation identity independent of turnGeneration. */
export function createSteering(context: {
  get: () => SessionStoreState;
  set: StoreApi<SessionStoreState>["setState"];
  binding: () => SessionBinding | null;
  cancel: () => void;
  persist: () => Promise<void>;
  hasProgress: () => boolean;
  /** 立即发送前的模型准备：先应用待生效的模型选择；返回 false 表示失败，消息保留并暂停队列。 */
  prepareModel?: () => Promise<boolean>;
  original: () => {
    editorContext?: EditorContext;
    text: string;
    attachments?: readonly ContentBlock[];
    skillReferences?: readonly PromptSkillReference[];
  } | null;
}) {
  const { get, set } = context;
  let pending: Intent | undefined;
  let sending: Intent | undefined;
  let interrupted: InterruptedSteer | undefined;
  const deliveries = new Set<Intent>();
  const activeIds = () => [
    ...(pending ? [pending.id, ...(pending.originalId ? [pending.originalId] : [])] : []),
    ...Array.from(deliveries, (intent) => intent.id),
    ...(interrupted ? [interrupted.id] : []),
  ];
  const entry = (intent: Intent) =>
    get().queuedPrompts.find(
      (item) => typeof item !== "string" && item.id === intent.id,
    );
  const current = (intent: Intent) =>
    pending === intent &&
    context.binding() === intent.binding &&
    get().activeSessionId === intent.sessionId &&
    get().queueStorageScope === intent.scope &&
    !get().operationsBlocked &&
    !get().isConnecting &&
    !get().isAwaitingUser &&
    !!entry(intent);
  function abort(approval = false, keepQueued = false) {
    if (!pending) return;
    const { id, timer, originalId, firstProgress, adopted } = pending;
    pending = undefined;
    clearTimeout(timer);
    set({
      steerPhase: undefined, steerEditableId: undefined, queuePaused: true, activeSteerIds: activeIds(),
      queuedPrompts: approval && firstProgress
        ? unsentQueue(id).flatMap<QueuedPrompt>((item) => typeof item === "string" ? [item]
          : item.id === originalId ? []
            : item.id === id ? [{ ...item, steerQuiet: true as const }] : item)
        // 认领的消息仍是普通排队消息；加上引导专用标记会让它通不过落盘校验。
        : unsentQueue(id).map((item) => keepQueued && !adopted && typeof item !== "string" && item.id === id && item.steerDelivery === "pending"
          ? { ...item, steerPaused: true as const } : item),
    });
  }
  /** 去掉发送前加上的投递状态，ID、内容和位置都不变。 */
  const toOrdinary = (item: Exclude<QueuedPrompt, string>): Exclude<QueuedPrompt, string> => {
    const ordinary: Record<string, unknown> = { ...item };
    delete ordinary.steerDelivery;
    return ordinary as Exclude<QueuedPrompt, string>;
  };
  /** 发送没有进行的条目回到待发状态；被认领的排队消息则恢复成普通排队消息，留在原位。 */
  function unsentQueue(id: string, adopted?: true) {
    const queue = get().queuedPrompts;
    return queue.map((item) => {
      if (typeof item === "string" || item.id !== id || item.steerDelivery !== "unknown")
        return item;
      return adopted ? toOrdinary(item) : { ...item, steerDelivery: "pending" as const };
    });
  }
  function remember(id: string, flags: TurnFlags) {
    const { activeSessionId, queueStorageScope } = get();
    if (!activeSessionId || !queueStorageScope) return;
    interrupted = { id, sessionId: activeSessionId, scope: queueStorageScope, ...turnFlags(flags) };
  }
  function discardRetry() {
    if (!interrupted) return;
    interrupted = undefined;
    set({ activeSteerIds: activeIds() });
  }
  async function save(intent: Intent) {
    let revision: number;
    do {
      revision = intent.revision;
      await context.persist();
      if (!current(intent)) return false;
    } while (revision !== intent.revision);
    return true;
  }
  async function follow(intent: Intent) {
    if (
      !intent.ready ||
      !intent.outcome ||
      intent.finishing ||
      !current(intent)
    )
      return;
    intent.finishing = true;
    clearTimeout(intent.timer);
    set({ steerPhase: "waiting", steerEditableId: undefined });
    const remainingDelay = intent.outcome === "cancelled" &&
      intent.cancelRequestedAt !== undefined
      ? STEER_AFTER_CANCEL_DELAY_MS - (Date.now() - intent.cancelRequestedAt)
      : 0;
    if (remainingDelay > 0)
      await new Promise<void>((resolve) =>
        setTimeout(resolve, remainingDelay),
      );
    if (!current(intent)) return;
    try {
      if (!(await save(intent))) return;
      // 立即发送的是一条独立消息：待生效的模型选择要先落在它身上，和正常出队时一致。
      if (intent.ownTurn && context.prepareModel && !(await context.prepareModel())) {
        // 输入框里的立即发送原本是待发的引导条目；切换失败后回到普通队列，
        // 继续队列时会重新切换模型并发送。
        if (!intent.adopted)
          set({
            queuedPrompts: get().queuedPrompts.map((item) =>
              typeof item !== "string" && item.id === intent.id ? toOrdinary(item) : item),
          });
        abort(false, true);
        return;
      }
      if (!current(intent)) return;
      // Write uncertainty BEFORE dispatch, so a crash can never automatically replay it.
      set({
        queuedPrompts: get().queuedPrompts.map((item) =>
          typeof item !== "string" && item.id === intent.id
            ? { ...item, steerDelivery: "unknown" }
            : item,
        ),
      });
      if (!(await save(intent))) return;
      const item = entry(intent);
      if (!item || typeof item === "string") return;
      if (blockedEditorReplay(item)) {
        abort();
        return;
      }
      pending = undefined;
      sending = intent;
      deliveries.add(intent);
      set({ steerPhase: undefined });
      const accepted = get().sendPrompt(
        item.text,
        item.attachments,
        queuedSkillOptions(item),
      );
      sending = undefined;
      if (!accepted) {
        deliveries.delete(intent);
        set({
          queuePaused: true, activeSteerIds: activeIds(), queuedPrompts: unsentQueue(intent.id, intent.adopted),
        });
      }
    } catch {
      if (pending === intent) abort();
    }
  }
  async function start(intent: Intent) {
    if (!current(intent) || intent.saving || intent.cancelRequestedAt !== undefined || intent.finishing) return;
    intent.saving = true;
    try {
      if (!(await save(intent))) return;
      intent.ready = true;
      if (intent.outcome) {
        await follow(intent);
        return;
      }
      if (!intent.firstProgress && !context.hasProgress()) {
        set({ steerPhase: "awaiting-agent" });
        return;
      }
      set({ steerPhase: "cancelling", steerEditableId: undefined, turnState: "cancelling" });
      if (!current(intent)) return;
      intent.cancelRequestedAt = Date.now();
      intent.timer = setTimeout(() => abort(false, true), STEER_WAIT_LIMIT_MS);
      context.cancel();
    } catch {
      if (pending === intent) {
        if (get().turnState === "cancelling") set({ turnState: "unknown" });
        abort(false, true);
      }
    } finally {
      intent.saving = false;
    }
  }
  function settleDelivery(intent: Intent | undefined, reason: StopReason | null) {
    if (!intent || !deliveries.delete(intent)) return;
    const state = get();
    if (state.queueStorageScope !== intent.scope) {
      set({ activeSteerIds: activeIds() });
      return;
    }
    set({
      queuedPrompts: reason !== null || intent.attempted
        ? state.queuedPrompts.filter(
            (item) => typeof item === "string" || item.id !== intent.id,
          )
        : unsentQueue(intent.id, intent.adopted),
      queuePaused: reason === null || !!pending || intent.paused ||
        (!!state.directSteering &&
          state.queuedPrompts.some((item) => !isSteerOutboxEntry(item))),
      activeSteerIds: activeIds(),
    });
  }
  /** 为一条消息取得发送名额：新建的引导排在队首，认领的排队消息留在原位。 */
  const begin = (
    entry: Exclude<QueuedPrompt, string> & { readonly id: string },
    binding: SessionBinding | null,
    state: SessionStoreState,
    flags: TurnFlags,
  ): boolean => {
    if (
      blockedEditorReplay(entry) ||
      !binding?.supportsSteer ||
      !state.activeSessionId ||
      !state.queueStorageScope ||
      state.operationsBlocked ||
      state.isConnecting ||
      state.isAwaitingUser ||
      pending ||
      !state.isAgentRunning ||
      state.turnState !== "running"
    )
      return false;
    const intent: Intent = {
      id: entry.id,
      binding,
      sessionId: state.activeSessionId,
      scope: state.queueStorageScope,
      paused: [...deliveries].at(-1)?.paused ?? state.queuePaused,
      revision: 0,
      ready: false,
      finishing: false,
      ...turnFlags(flags),
    };
    const original = context.original();
    if (original && !deliveries.size) intent.originalId = crypto.randomUUID();
    const originalEntry: QueuedPrompt[] =
      intent.originalId && original
        ? [
            {
              id: intent.originalId,
              text: original.text,
              ...editorFields(original.editorContext),
              attachments: original.attachments ?? [],
              ...(original.skillReferences
                ? { skillReferences: original.skillReferences }
                : {}),
              steerDelivery: "unknown" as const,
              steerOriginal: true as const,
            },
          ]
        : [];
    pending = intent;
    set({
      queuePaused: true,
      activeSteerIds: activeIds(),
      steerPhase: "saving",
      steerEditableId: intent.id,
      queuedPrompts: flags.adopted
        ? [...originalEntry, ...state.queuedPrompts]
        : [entry, ...originalEntry, ...state.queuedPrompts],
    });
    void start(intent);
    return true;
  };
  return {
    abort,
    agentProgress() {
      if (pending) void start(pending);
    },
    withdraw(id: string) {
      if (pending?.id !== id || get().steerEditableId !== id) return false;
      const { originalId, paused } = pending;
      pending = undefined;
      set({
        steerPhase: undefined,
        steerEditableId: undefined,
        queuePaused: paused,
        activeSteerIds: activeIds(),
        queuedPrompts: get().queuedPrompts.filter((item) =>
          typeof item === "string" || (item.id !== id && item.id !== originalId)),
      });
      return true;
    },
    discardRetry,
    startHeld(id: string, originalId: string, paused: boolean, outcome?: StopReason) {
      const { activeSessionId, queueStorageScope } = get();
      const binding = context.binding();
      if (pending || !binding?.supportsSteer || !activeSessionId || !queueStorageScope)
        return false;
      const intent: Intent = {
        id, originalId: outcome ? undefined : originalId, binding,
        sessionId: activeSessionId, scope: queueStorageScope, paused,
        revision: 0, ready: false, finishing: false, firstProgress: true, outcome,
      };
      pending = intent;
      if (!current(intent)) {
        pending = undefined;
        return false;
      }
      set({
        steerPhase: "saving", queuePaused: true, activeSteerIds: activeIds(),
        ...(outcome ? { queuedPrompts: get().queuedPrompts.filter((item) =>
          typeof item === "string" || item.id !== originalId) } : {}),
      });
      void start(intent);
      return true;
    },
    suspend() {
      const cancelRequested = pending?.cancelRequestedAt !== undefined;
      if (pending && cancelRequested && !pending.retried) remember(pending.id, pending);
      abort(false, !cancelRequested);
    },
    recover() {
      const retry = interrupted;
      if (!retry) return;
      const binding = context.binding();
      if (!binding?.supportsSteer) {
        discardRetry();
        return;
      }
      const intent: Intent = {
        ...retry, binding, paused: true, revision: 0, ready: true,
        finishing: false, outcome: "end_turn", retried: true,
      };
      interrupted = undefined;
      pending = intent;
      if (!current(intent)) {
        abort();
        return;
      }
      set({ steerPhase: "saving", activeSteerIds: activeIds() });
      void follow(intent);
    },
    reset(this: void) {
      abort();
      for (const intent of deliveries) settleDelivery(intent, null);
      sending = undefined;
      const ids = activeIds();
      if (ids.length || get().activeSteerIds?.length) set({ activeSteerIds: ids });
    },
    pauseOrdinaryQueue() {
      for (const intent of deliveries) intent.paused = true;
      if (pending) pending.paused = true;
    },
    pause() {
      for (const intent of deliveries) intent.paused = true;
      discardRetry();
      abort();
    },
    resume() {
      for (const intent of deliveries) intent.paused = false;
      if (pending) pending.paused = false;
    },
    get active() {
      return !!pending;
    },
    get dispatching() {
      return !!sending;
    },
    captureDelivery: () => sending,
    confirmDelivery(intent: Intent | undefined) {
      if (!intent || !deliveries.has(intent) || get().queueStorageScope !== intent.scope) return;
      set({
        queuedPrompts: get().queuedPrompts.filter(
          (item) => typeof item === "string" || item.id !== intent.id,
        ),
      });
    },
    steer(
      this: void,
      text: string,
      attachments: readonly ContentBlock[] = [],
      options?: SendOptions,
    ): boolean {
      const binding = context.binding();
      const state = get();
      if (
        !binding?.supportsSteer ||
        !state.activeSessionId ||
        !state.queueStorageScope ||
        state.operationsBlocked ||
        state.isConnecting ||
        state.isAwaitingUser ||
        (!text.trim() && !attachments.length) ||
        (attachments.length &&
          (!binding.supportsImages ||
            !binding.promptBlocks ||
            attachments.some((b) => b.type !== "image")))
      )
        return false;
      if (pending) {
        // 新输入不并入已被立即发送认领的排队消息，否则会改写用户排好的那条内容。
        if (!current(pending) || pending.adopted) return false;
        const id = pending.id;
        pending.revision++;
        set({
          queuedPrompts: state.queuedPrompts.map((item) => {
            if (typeof item === "string" || item.id !== id) return item;
            const supplement = text.trim();
            const skillReferences = appendPromptSkillReferences(
              item.skillReferences,
              options?.skillReferences,
              item.text && supplement ? item.text.length + 2 : item.text.length,
            );
            return {
              ...item,
              text: [item.text, supplement].filter(Boolean).join("\n\n"),
              attachments: [...item.attachments, ...attachments],
              ...editorFields(item.editorContext, options?.editorContext),
              ...(skillReferences ? { skillReferences } : {}),
            };
          }),
        });
        return true;
      }
      return begin(
        {
          id: crypto.randomUUID(),
          text: text.trim(),
          attachments,
          ...editorFields(options?.editorContext),
          ...(options?.skillReferences?.length
            ? { skillReferences: options.skillReferences }
            : {}),
          steerDelivery: "pending" as const,
        },
        binding,
        state,
        // 输入框里的立即发送：作为独立的一轮发出，不标「补充」。
        options?.sendNow ? { ownTurn: true } : {},
      );
    },
    /** 立即发送：原位认领一条普通排队消息，当前轮取消后优先发出；不与进行中的引导合并。 */
    steerQueued(this: void, id: string): boolean {
      const state = get();
      const entry = state.queuedPrompts.find(
        (
          item,
        ): item is Exclude<QueuedPrompt, string> & { readonly id: string } =>
          typeof item !== "string" && item.id === id,
      );
      if (
        !entry ||
        isSteerOutboxEntry(entry) ||
        entry.waitsForModel ||
        state.activeSteerIds?.includes(id)
      )
        return false;
      return begin(entry, context.binding(), state, { adopted: true, ownTurn: true });
    },
    originalFinished(reason: StopReason | null) {
      if (!pending) return;
      if (reason === null) {
        abort(false, pending.cancelRequestedAt === undefined);
        return;
      }
      const originalId = pending.originalId;
      if (originalId) {
        pending.originalId = undefined;
        set({
          queuedPrompts: get().queuedPrompts.filter((item) =>
            typeof item === "string" || item.id !== originalId),
          activeSteerIds: activeIds(),
        });
      }
      pending.outcome = reason;
      if (!pending.saving) void follow(pending);
    },
    settleDelivery,
  };
}
