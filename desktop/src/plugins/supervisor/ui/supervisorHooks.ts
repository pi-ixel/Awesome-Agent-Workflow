/** Supervisor 界面各处共用的数据和操作。 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { listProjects } from "../../../shared/projectList.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type { AgentsService } from "../../agents/service.ts";
import type {
  ProjectConversationViewProps,
  ProjectService,
  SessionRequest,
} from "../../project/service.ts";
import type {
  ScheduledTasksService,
  TaskRun,
} from "../../scheduledTasks/service.ts";
import type { TaskBoardService } from "../../taskBoard/service.ts";
import type { Chat } from "../chat/chat.ts";
import type { Ledger } from "../ledger/ledger.ts";
import type { MatterActions } from "../matters/actions.ts";
import type {
  Matter,
  SessionRef,
  Work,
  WorkSession,
} from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import type { Runs } from "../runs/runs.ts";
import { executorId } from "../schedules/executor.ts";
import type { SettingsStore } from "../settings/settings.ts";
import type { Threads } from "../threads/threads.ts";
import type { WorkRunner } from "../works/runner.ts";
import type { Judgment, Waker } from "../works/wake.ts";
import type { ViewStore } from "./view.ts";

export interface SupervisorUi {
  readonly view: ViewStore;
  readonly matters: MatterStore;
  readonly actions: MatterActions;
  readonly runner: Pick<WorkRunner, "stop" | "sendNow" | "dropOutbox">;
  readonly threads: Threads;
  readonly waker: Pick<Waker, "store" | "wake" | "usedToday">;
  readonly chat: Chat;
  readonly settings: SettingsStore;
  readonly ledger: Ledger;
  readonly runs: Pick<Runs, "list" | "prune">;
  /** 又记下一次运行时变化。 */
  readonly runsVersion: StoreApi<number>;
  readonly scheduledTasks: Pick<
    ScheduledTasksService,
    | "store"
    | "change"
    | "runNow"
    | "openRunDetails"
    | "scheduleText"
    | "nextAt"
    | "TaskEditor"
  >;
  readonly project: ProjectService;
  readonly agents: Pick<
    AgentsService,
    | "configuration"
    | "executableConfiguration"
    | "scan"
    | "listBuiltins"
    | "resolve"
    | "selectedId"
  >;
  readonly taskBoard: Pick<TaskBoardService, "store">;
  /** 应用的主会话视图；项目界面没装配时为空。 */
  readonly conversationView: ReadonlySnapshot<{
    readonly View?: ComponentType<ProjectConversationViewProps>;
  }>;
  /** Supervisor 的工作目录；还没准备好时为空。 */
  readonly home: () => string | null;
  readonly judgmentOf: (matter: Matter) => Judgment;
  readonly openThread: (threadId: string) => void;
  readonly openMatter: (id: string) => void;
  readonly openTask: (id: string) => void;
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

/** 交给 Supervisor 的定时任务和它们的运行，新的在前。 */
export function useSchedules() {
  const { scheduledTasks } = useSupervisor();
  const { tasks, runs } = useStore(scheduledTasks.store);
  return useMemo(() => {
    const own = tasks.filter((task) => task.executor === executorId);
    const ids = new Set(own.map(({ id }) => id));
    return {
      tasks: own,
      runs: runs
        .filter((run) => ids.has(run.taskId))
        .sort((a, b) => b.at - a.at),
    };
  }, [tasks, runs]);
}

/** 执行一次操作；没做成时把原因显示在页面上。 */
export function useRun() {
  const { view } = useSupervisor();
  return (operation: Promise<unknown>): Promise<boolean> =>
    operation.then(
      () => true,
      (cause: unknown) => {
        view.setState({
          error: cause instanceof Error ? cause.message : String(cause),
        });
        return false;
      },
    );
}

/** 已知项目（当前、置顶、最近）与显示名。 */
export function useProjects() {
  const { project } = useSupervisor();
  const workspace = useRegisteredSnapshot(
    project.projects.workspace,
    (state) => state,
  );
  return useMemo(() => listProjects(workspace), [workspace]);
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
      looking === threadId || pending.includes(threadId),
  );
  return isRunning || isLooking;
}

/** 停在等用户授权或回答的地方的对话。 */
export function useAsking(): readonly string[] {
  const { threads } = useSupervisor();
  return useStore(threads.store, ({ asking }) => asking);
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
  session: WorkSession | undefined,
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

/** 会话还在做时，它最近说的一句，跟着更新。 */
export function useDoing(work: Work): string {
  const { project } = useSupervisor();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const { session } = work;
  const isFollowing = work.status === "running" && session !== undefined;
  useEffect(() => {
    if (!session || !isFollowing) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = project.sessions.watchEvents(session, () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        refresh();
      }, 1000);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [project, session, isFollowing]);
  if (!session || !isFollowing) return "";
  const items = project.sessions.readLiveSession?.(session)?.items ?? [];
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "user") return "";
    if (item.kind === "assistant" && item.text.trim())
      return item.text.trim().split("\n").at(-1) ?? "";
  }
  return "";
}
