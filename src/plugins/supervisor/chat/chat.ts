/**
 * 页面中间的对话：把选中的对话显示在应用的主会话视图里。
 *
 * - 进入页面时借用应用的当前会话，离开时还给原来的项目会话；
 * - 已经接上的直接换过去；还没接上的先显示存在本机的内容，照样能打字、能发，
 *   接上了再换成会话视图，先发的那几句随后送到；
 * - 正看着的对话换了一段（换 Agent、上下文满了）时跟着换过去；
 * - 页面还开着、应用的当前会话却被别处换走时，换回来：否则画面上是这个对话，
 *   发送和授权却按别的会话处理，点了没有反应。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { HostStorage } from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { Threads } from "../threads/threads.ts";
import {
  DEFAULT_QUICK_ACTIONS,
  parseQuickActions,
  serializeQuickActions,
  type AssistantQuickAction,
} from "../ui/quickActions.ts";
import type { ViewStore } from "../ui/view.ts";

/** 和原来看板对话的快捷指令同一份记录。 */
export const quickActionsKey = "aaw-desktop/task-board-assistant.v1";

const regainMs = 300;
const fillMs = 100;

export interface ChatState {
  /** 会话视图里现在是哪个对话的哪一段；还没换上时为空。 */
  readonly shown: {
    readonly threadId: string;
    readonly sessionId: string;
  } | null;
  /** 还没接上时发的，接上后送到。 */
  readonly outbox: Readonly<Record<string, readonly string[]>>;
  /** 会话开好了但没能显示出来。 */
  readonly error: string;
  readonly quickActions: readonly AssistantQuickAction[];
}

export function createChat(deps: {
  readonly project: Pick<
    ProjectService,
    "projects" | "sessions" | "conversation" | "drafts"
  >;
  readonly storage: HostStorage;
  readonly threads: Threads;
  readonly view: ViewStore;
  readonly home: () => string | null;
  readonly persist: () => void;
}) {
  const { project, threads, view, storage } = deps;
  const store = createStore<ChatState>(() => ({
    shown: null,
    outbox: {},
    error: "",
    quickActions: parseQuickActions(storage.getItem(quickActionsKey)),
  }));
  let isEntered = false;
  let request = 0;
  /** 换上之后确实是当前会话；只在这之后被换走才换回来，免得反复争抢。 */
  let isHeld = false;
  let regainTimer: ReturnType<typeof setTimeout> | undefined;

  /** 主会话视图里现在就是这一段。 */
  const isForeground = (sessionId: string) => {
    const home = deps.home();
    const { activePath } = project.projects.workspace.getState();
    return (
      home !== null &&
      activePath !== null &&
      pathKey(activePath) === pathKey(home) &&
      project.conversation.foreground.session.getState().activeSessionId ===
        sessionId
    );
  };

  async function show(): Promise<void> {
    const mine = ++request;
    const { page, threadId } = view.getState();
    if (!isEntered || page !== "chat") return;
    if (!threads.store.getState().isLoaded || !threads.get(threadId)) return;
    const isCurrent = () =>
      mine === request && isEntered && view.getState().threadId === threadId;
    if (store.getState().shown?.threadId !== threadId)
      store.setState({ shown: null });
    store.setState({ error: "" });
    let target = threads.ready(threadId);
    // 接着的直接换过去；该换一段的（上下文满了）在后台换好，再跟着换。
    if (target) void threads.open(threadId).catch(() => {});
    else
      try {
        target = await threads.open(threadId);
      } catch {
        return; // 原因在对话自己的状态里。
      }
    if (!isCurrent()) return;
    if (!isForeground(target.sessionId))
      try {
        await project.sessions.openSessionFromEntry(
          target.workspacePath,
          target.sessionId,
          target.agentKey,
        );
      } catch (cause) {
        if (isCurrent()) store.setState({ error: describeUnknownError(cause) });
        return;
      }
    if (!isCurrent()) return;
    store.setState({ shown: { threadId, sessionId: target.sessionId } });
    isHeld = isForeground(target.sessionId);
  }

  function regain() {
    clearTimeout(regainTimer);
    if (!isHeld) return;
    // 换会话要分几步写状态，等它稳定下来再看。
    regainTimer = setTimeout(() => {
      const { shown } = store.getState();
      if (!isHeld || !isEntered || !shown || view.getState().page !== "chat")
        return;
      if (isForeground(shown.sessionId)) return;
      isHeld = false;
      void show();
    }, regainMs);
  }

  const stops = [
    project.projects.workspace.subscribe(regain),
    project.conversation.foreground.session.subscribe(regain),
    view.subscribe((next, previous) => {
      if (next.threadId !== previous.threadId || next.page !== previous.page)
        void show();
    }),
    threads.store.subscribe((next, previous) => {
      const { threadId } = view.getState();
      const thread = next.threads[threadId];
      if (next.isLoaded !== previous.isLoaded) {
        void show();
        return;
      }
      if (!thread || thread === previous.threads[threadId]) return;
      const current = thread.segments.at(-1)?.sessionId;
      const { shown } = store.getState();
      // 后台换了一段，或这个对话刚建好。
      if (
        !previous.threads[threadId] ||
        (shown?.threadId === threadId && current && current !== shown.sessionId)
      )
        void show();
    }),
  ];

  /** 页面打开时调用，返回离开时的收尾。 */
  function enter(): () => void {
    const giveBack = project.sessions.lendForeground();
    isEntered = true;
    void show();
    return () => {
      isEntered = false;
      isHeld = false;
      request += 1;
      store.setState({ shown: null });
      giveBack();
    };
  }

  const deliveries = new Map<string, Promise<boolean>>();
  /** 还没接上时先收下，接上后按先后送到；没送到、也没放回输入框的返回 false。 */
  function sendSoon(threadId: string, text: string): Promise<boolean> {
    const change = (update: (texts: readonly string[]) => readonly string[]) =>
      store.setState(({ outbox }) => ({
        outbox: { ...outbox, [threadId]: update(outbox[threadId] ?? []) },
      }));
    change((texts) => [...texts, text]);
    const sent = (deliveries.get(threadId) ?? Promise.resolve(true)).then(() =>
      threads
        .tell(threadId, text)
        .then(
          () => true,
          // 会话视图已经换上了，放回那个输入框；还没换上由发的那边放回去。
          () =>
            store.getState().shown?.threadId === threadId &&
            project.drafts.composer.prefill(text),
        )
        .finally(() =>
          change((texts) => {
            const at = texts.indexOf(text);
            return texts.filter((_, index) => index !== at);
          }),
        ),
    );
    deliveries.set(threadId, sent);
    return sent;
  }

  function saveQuickActions(next: readonly AssistantQuickAction[]) {
    store.setState({ quickActions: next });
    storage.setItem(quickActionsKey, serializeQuickActions(next));
    deps.persist();
  }

  return {
    store,
    enter,
    retry: show,
    sendSoon,
    /** 填进输入框，由人看过、补充后再发。 */
    fill: (prompt: string) => project.drafts.composer.prefill(prompt),
    /** 换到那个对话之后再填；中途去了别处就算了。 */
    fillIn(threadId: string, prompt: string) {
      const isReady = () => store.getState().shown?.threadId === threadId;
      // 会话视图换上之后输入框才接得住。
      const fill = () =>
        setTimeout(() => project.drafts.composer.prefill(prompt), fillMs);
      if (isReady()) {
        fill();
        return;
      }
      const stop = () => {
        for (const one of waits) one();
      };
      const waits = [
        store.subscribe(() => {
          if (!isReady()) return;
          stop();
          fill();
        }),
        view.subscribe((next) => {
          if (next.threadId !== threadId || next.page !== "chat") stop();
        }),
      ];
    },
    saveQuickAction: (input: {
      readonly id?: string;
      readonly label: string;
      readonly prompt: string;
    }) => {
      const label = input.label.trim();
      if (!label || !input.prompt.trim()) return;
      const current = store.getState().quickActions;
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
        store.getState().quickActions.filter((item) => item.id !== id),
      ),
    resetQuickActions: () => saveQuickActions(DEFAULT_QUICK_ACTIONS),
    dispose: () => {
      clearTimeout(regainTimer);
      for (const stop of stops) stop();
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
