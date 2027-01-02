/** Supervisor 界面各处共用的数据和操作。 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { pathKey } from "../../../shared/panelPaths.ts";
import { listProjects } from "../../../shared/projectList.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type { ReplyFileActions } from "../../../shared/ui/markdown/systemBrowser.ts";
import type { AgentsService } from "../../agents/service.ts";
import type {
  PendingConversationProps,
  ProjectConversationViewProps,
  ProjectService,
  SessionDoing,
  SessionRequest,
  SessionTarget,
} from "../../project/service.ts";
import type {
  ScheduledTasksService,
  TaskRun,
} from "../../scheduledTasks/service.ts";
import type { BoardSource } from "../board/source.ts";
import type { Breaches } from "../bots/breaches.ts";
import type { BotConfigEditor } from "../bots/config.ts";
import type { BotLifecycle } from "../bots/lifecycle.ts";
import { mainBot, type Bot } from "../bots/model.ts";
import type { Plans } from "../bots/plans.ts";
import type { Standing } from "../bots/standing.ts";
import type { BotStore } from "../bots/store.ts";
import type { Chat } from "../chat/chat.ts";
import { isPendingPermissionForThread, type Ledger } from "../ledger/ledger.ts";
import type { MatterActions } from "../matters/actions.ts";
import { askQueue, needsUser } from "../matters/asks.ts";
import {
  isOpen,
  listedAs,
  type Matter,
  type SessionRef,
  type WorkSession,
} from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import type { Runs } from "../runs/runs.ts";
import { ownSchedules } from "../schedules/own.ts";
import type { SettingsStore } from "../settings/settings.ts";
import type { Threads } from "../threads/threads.ts";
import type { WorkRunner } from "../works/runner.ts";
import type { Waker } from "../works/wake.ts";
import type { Creation } from "./create/creation.ts";
import type { Place } from "./place.ts";
import type { SettingsTab, ViewStore } from "./view.ts";

export interface SupervisorUi {
  readonly view: ViewStore;
  readonly matters: MatterStore;
  readonly actions: MatterActions;
  readonly runner: Pick<WorkRunner, "stop" | "sendNow" | "dropOutbox">;
  readonly threads: Threads;
  readonly waker: Pick<Waker, "store" | "wake" | "usedToday">;
  readonly chat: Chat;
  readonly settings: SettingsStore;
  readonly bots: Pick<BotStore, "store" | "get" | "main" | "others">;
  readonly config: BotConfigEditor;
  readonly lifecycle: Pick<BotLifecycle, "remove">;
  /** 实习期里用户看得怎样，放不放手。 */
  readonly standing: Pick<Standing, "looked" | "letGo">;
  readonly creation: Creation;
  /** 正在写的新建 Bot 的稿子。 */
  readonly plans: Pick<Plans, "store" | "get" | "note" | "setLook">;
  readonly ledger: Ledger;
  /** 应用的侧栏收没收起。 */
  readonly navigation: Pick<
    StoreApi<{ readonly sidebarCollapsed: boolean }>,
    "getState" | "getInitialState" | "subscribe"
  >;
  /** 使用过的未启用能力。 */
  readonly breaches: Breaches["store"];
  readonly runs: Pick<Runs, "list" | "prune">;
  /** 又记下一次运行时变化。 */
  readonly runsVersion: StoreApi<number>;
  readonly scheduledTasks: Pick<
    ScheduledTasksService,
    | "store"
    | "change"
    | "runNow"
    | "openRunDetails"
    | "closeRunDetails"
    | "scheduleText"
    | "nextAt"
    | "TaskEditor"
  >;
  readonly project: {
    readonly projects: Pick<ProjectService["projects"], "workspace">;
    readonly sessions: Pick<
      ProjectService["sessions"],
      "activity" | "watchEvents"
    >;
    readonly conversation: Pick<
      ProjectService["conversation"],
      "foreground" | "readRequest" | "readDoing" | "RequestDialog"
    >;
  };
  readonly agents: Pick<
    AgentsService,
    | "configuration"
    | "executableConfiguration"
    | "scan"
    | "listBuiltins"
    | "resolve"
    | "selectedId"
  >;
  /** 没装看板时一条待办都没有。 */
  readonly board: Pick<BoardSource, "tasks" | "openTask">;
  /** 应用的主会话视图；项目界面没装配时为空。 */
  readonly conversationView: ReadonlySnapshot<{
    readonly View?: ComponentType<ProjectConversationViewProps>;
    /** 会话还没接上时用的。 */
    readonly Pending?: ComponentType<PendingConversationProps>;
    /** 断开并重连。 */
    readonly Reconnect?: ComponentType;
  }>;
  /** 右侧边栏：看哪个项目、开着什么。 */
  readonly place: Pick<
    Place,
    "store" | "show" | "projectFor" | "toggleProgress" | "openRun" | "enter"
  >;
  /** 输入框「/」菜单里的工作流；没装工作流时为空。 */
  readonly slash: ReadonlySnapshot<{
    readonly extension: ProjectConversationViewProps["extension"];
  }>;
  /** Supervisor 的工作目录；还没准备好时为空。 */
  readonly home: () => string | null;
  readonly openThread: (threadId: string) => void;
  readonly openMatter: (id: string) => void;
  /** 打开一次自动运行的对话。 */
  readonly openRunChat: (run: TaskRun) => Promise<void>;
  readonly openSession: (
    session: Pick<WorkSession, "workspacePath" | "agentKey" | "sessionId">,
  ) => Promise<void>;
  /** 打开读过的会话。 */
  readonly openSource: (session: SessionRef) => Promise<void>;
  /** 决定一条申请，并告诉等着的对话。 */
  readonly decide: (
    id: string,
    choice: "once" | "always" | "deny",
  ) => Promise<void>;
  /** 话里提到的文件：在就能点，点了在右边看。 */
  readonly fileActions: Required<ReplyFileActions>;
  readonly pickFolder: (title: string) => Promise<string | null>;
  readonly pickFiles: (title: string) => Promise<readonly string[]>;
  /** 选个位置存成文件；取消时返回 false。 */
  readonly saveFile: (name: string, contents: string) => Promise<boolean>;
}

export const SupervisorUiContext = createContext<SupervisorUi | null>(null);

export function useSupervisor(): SupervisorUi {
  const ui = useContext(SupervisorUiContext);
  if (!ui) throw new Error("Supervisor 界面没有装配");
  return ui;
}

/** 当天只写时刻，隔天的带上日期。 */
export const timeText = (at: number) => {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : date.toLocaleString("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
};

/** 交给 Supervisor 和各个 Bot 的定时任务和它们的运行，新的在前；给出 botId 时只看它的。 */
export function useSchedules(botId?: string) {
  const { scheduledTasks } = useSupervisor();
  const { tasks, runs } = useStore(scheduledTasks.store);
  return useMemo(() => {
    const own = ownSchedules({ tasks, runs }, botId);
    return { ...own, runs: own.runs.sort((a, b) => b.at - a.at) };
  }, [tasks, runs, botId]);
}

/** Supervisor 和每个 Bot，按编号找；不知道是谁的、已经删掉的算 Supervisor。 */
export function useBot(botId: string | undefined): Bot {
  const { bots } = useSupervisor();
  return useStore(
    bots.store,
    ({ bots: all }) => all.find(({ id }) => id === botId) ?? all[0]!,
  );
}
/** 用户可以给 Supervisor 改名字，界面上提到它都用这个。 */
export const useMainName = () => useBot(mainBot).name;

/** 执行一次操作；没做成时把原因显示在页面上。 */
export function useRun() {
  const { view } = useSupervisor();
  return useCallback(
    (operation: Promise<unknown>): Promise<boolean> =>
      operation.then(
        () => true,
        (cause: unknown) => {
          view.setState({
            error: cause instanceof Error ? cause.message : String(cause),
          });
          return false;
        },
      ),
    [view],
  );
}

/** 去设置、某个 Bot 的表现、新建。 */
export function useGo() {
  const { view, openThread, creation } = useSupervisor();
  const run = useRun();
  return useMemo(() => {
    const clear = { error: "", recordsOf: null } as const;
    return {
      thread: openThread,
      settings: (botId: string, settingsTab?: SettingsTab) =>
        view.setState({
          ...clear,
          page: "settings",
          botId,
          ...(settingsTab ? { settingsTab } : {}),
        }),
      performance: (botId: string) =>
        view.setState({ ...clear, page: "performance", botId }),
      create: () => void run(creation.open()),
      inbox: () => view.setState({ ...clear, page: "inbox" }),
    };
  }, [view, openThread, creation, run]);
}

/** 已知项目（当前、置顶、最近）与显示名。 */
export function useProjects() {
  const { project } = useSupervisor();
  const workspace = useRegisteredSnapshot(
    project.projects.workspace,
    (state) => state,
  );
  return useMemo(
    () => ({
      ...listProjects(workspace),
      /** 和左边项目列表一样的先后；正打开的不提到最前，切换项目时不跳。 */
      order: [
        ...(workspace?.pinnedPaths ?? []),
        ...(workspace?.recentWorkspaces.map(({ path }) => path) ?? []),
      ].map(pathKey),
    }),
    [workspace],
  );
}

/** Supervisor 正在看、正在回复这件事。 */
export function useIsThinking(threadId: string): boolean {
  const { threads, waker } = useSupervisor();
  const isRunning = useStore(threads.store, ({ running }) =>
    running.includes(threadId),
  );
  const isLooking = useStore(
    waker.store,
    ({ looking, pending }) =>
      looking.includes(threadId) || pending.includes(threadId),
  );
  return isRunning || isLooking;
}

/** 手下有没有 Bot；一个都没有时，不用写谁在办。 */
export function useHasBots(): boolean {
  const { bots } = useSupervisor();
  return useStore(bots.store, (state) => state.bots.length > 1);
}

/**
 * 哪些事在等用户：它自己的、它交给 Bot 的那几份里的，和在它们的对话里申请的许可。
 * 返回正在等的那一份，没有时为空。
 */
export function useWaitingPart(): (matter: Matter) => Matter | undefined {
  const { matters, ledger, threads } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const asking = useAsking();
  return useMemo(() => {
    const isWaiting = (matter: Matter) =>
      needsUser(matter, asking) ||
      permissions.some((item) =>
        isPendingPermissionForThread(item, threads.threadOf, matter.id),
      );
    const waiting = items.filter(isWaiting);
    return (matter) =>
      waiting.find(({ id }) => id === matter.id) ??
      waiting.find((item) => listedAs(item, items).id === matter.id);
  }, [items, permissions, asking, threads]);
}

/** 停在等用户授权或回答的地方的对话。 */
export function useAsking(): readonly string[] {
  const { threads } = useSupervisor();
  return useStore(threads.store, ({ asking }) => asking);
}

/** 汇报箱待处理汇总：待授权申请、待拍板事项、未读定时汇报。 */
export function useInboxSummary() {
  const { matters, ledger, scheduledTasks } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const openedRun = useStore(scheduledTasks.store, (state) => state.openedRun);
  const asking = useAsking();
  const { tasks, runs } = useSchedules();
  const pendingPermissions = useMemo(
    () => permissions.filter(({ status }) => status === "pending"),
    [permissions],
  );
  const asks = useMemo(() => askQueue(items, asking), [items, asking]);
  const freshRuns = useMemo(
    () => runs.filter(({ id, unread }) => unread || id === openedRun),
    [runs, openedRun],
  );
  const unreadRunCount = useMemo(
    () => runs.filter(({ unread }) => unread).length,
    [runs],
  );
  const openCount = useMemo(() => items.filter(isOpen).length, [items]);
  const actionCount = pendingPermissions.length + asks.length;
  return {
    tasks,
    pendingPermissions,
    asks,
    freshRuns,
    unreadRunCount,
    actionCount,
    total: actionCount + unreadRunCount,
    otherOpenCount: Math.max(0, openCount - asks.length),
  };
}

const watchFocus = (listener: () => void) => {
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
  };
};
/** 应用在前台。 */
export const useIsFocused = () =>
  useSyncExternalStore(watchFocus, () => document.hasFocus());

/** 执行会话停下来等用户的那件事，处理完就没有。 */
export function useRequest(
  session: SessionTarget | undefined,
): SessionRequest | undefined {
  const { project } = useSupervisor();
  // 只用来在有变化时重新读。
  useStore(project.sessions.activity, ({ entries }) =>
    session
      ? Object.values(entries).find(
          ({ sessionId }) => sessionId === session.sessionId,
        )?.pending
      : undefined,
  );
  return session && project.conversation.readRequest?.(session);
}

/** 事项对话现在的会话；还没说过话时没有。 */
export function useThreadTarget(threadId: string): SessionTarget | undefined {
  const { threads } = useSupervisor();
  const segment = useStore(threads.store, (state) =>
    state.threads[threadId]?.segments.at(-1),
  );
  return useMemo(
    () => (segment ? threads.targetOf(threadId) : undefined),
    [threads, threadId, segment],
  );
}

/** 会话这一轮做到哪了，跟着更新；不给会话时不看。 */
export function useDoing(
  target: SessionTarget | undefined,
): SessionDoing | undefined {
  const { project } = useSupervisor();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!target) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = project.sessions.watchEvents(target, () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        refresh();
      }, 1000);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [project, target]);
  return target && project.conversation.readDoing?.(target);
}

const minute = 60_000;
const elapsedText = (ms: number) => {
  const minutes = Math.floor(ms / minute);
  if (minutes < 1) return "刚开始";
  return minutes < 60
    ? `${minutes} 分钟`
    : `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
};
/** 从那时起过了多久，跟着走。 */
export function useElapsed(since: number | null | undefined): string {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!since) return;
    const timer = setInterval(() => setNow(Date.now()), minute / 2);
    return () => clearInterval(timer);
  }, [since]);
  return since ? elapsedText(now - since) : "";
}
