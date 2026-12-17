/** Supervisor 界面各处共用的数据和操作。 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
} from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { pathKey } from "../../../shared/panelPaths.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type {
  ProjectConversationViewProps,
  ProjectService,
} from "../../project/service.ts";
import type { ComponentType } from "react";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import type { HomeChat } from "../chat/homeChat.ts";
import type {
  ScheduledTasksService,
  TaskRun,
} from "../../scheduledTasks/service.ts";
import type { TaskBoardService } from "../../taskBoard/service.ts";
import type { FollowUpEngine } from "../followUps/engine.ts";
import type { Consultant } from "../sessions/consult.ts";
import type { SessionFinder } from "../sessions/finder.ts";
import type { Overseer } from "../oversight/overseer.ts";
import type { Ledger } from "../ledger/ledger.ts";
import { executorId } from "../schedules/executor.ts";
import type { WorkflowSource } from "../workflows/source.ts";
import type {
  ArrangedSession,
  FollowUp,
  FollowUpSession,
  FollowUpState,
} from "../followUps/state.ts";

export interface SupervisorUi {
  readonly store: StoreApi<FollowUpState>;
  readonly engine: FollowUpEngine;
  readonly overseer: Pick<Overseer, "store" | "setOn" | "setDailyLimit">;
  /** 在对话区打开最近一次看这条跟进项的对话。 */
  readonly openLookChat: (item: FollowUp) => Promise<void>;
  readonly ledger: Ledger;
  /** 决定一条申请，并告诉等着的对话。 */
  readonly decide: (
    id: string,
    choice: "once" | "always" | "deny",
  ) => Promise<void>;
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
  /** 在对话区打开一次自动运行的对话。 */
  readonly openRunChat: (run: TaskRun) => Promise<void>;
  readonly finder: SessionFinder;
  readonly consultant: Consultant;
  readonly workflows: WorkflowSource;
  readonly project: ProjectService;
  readonly taskBoard: Pick<TaskBoardService, "store">;
  /** 页面上的对话。 */
  readonly chat: HomeChat;
  /** 应用的主会话视图；项目界面没装配时为空。 */
  readonly conversationView: ReadonlySnapshot<{
    readonly View?: ComponentType<ProjectConversationViewProps>;
  }>;
  readonly openSession: (session: FollowUpSession) => Promise<void>;
  /** 打开安排好、还没开始用的旧会话。 */
  readonly openArranged: (
    session: Omit<ArrangedSession, "title" | "updatedAt">,
  ) => Promise<void>;
  readonly openTask: (id: string) => void;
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

/** 记录读不出来时只能看，不能改。 */
export const useIsReadonly = () =>
  useStore(useSupervisor().store, (state) => Boolean(state.loadError));

/** 执行一次操作；没做成时把原因显示在页面上。 */
export function useRun() {
  const { store } = useSupervisor();
  return (operation: Promise<unknown>): Promise<boolean> =>
    operation.then(
      () => true,
      (cause: unknown) => {
        // 保存失败时已经写了更具体的说明。
        if (!store.getState().error)
          store.setState({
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
  return useMemo(() => {
    const paths = [
      workspace?.activePath,
      workspace?.selectedPath,
      ...(workspace?.pinnedPaths ?? []),
      ...(workspace?.recentWorkspaces.map((entry) => entry.path) ?? []),
    ].filter((path): path is string => Boolean(path));
    const name = (path: string) =>
      workspace?.projectFolders?.[pathKey(path)]?.name || basenameOf(path);
    /** 可选的项目；当前这个不在已知项目里时也列出来。 */
    const options = (current: string | null) =>
      [
        ...new Map(
          [...paths, ...(current ? [current] : [])].map((path) => [
            pathKey(path),
            path,
          ]),
        ).values(),
      ].map((path) => ({ value: path, label: name(path) }));
    return { name, options };
  }, [workspace]);
}

/** 会话还在跑、又没有汇报进展时，跟着会话的最新内容更新。 */
function useLiveProgress(item: FollowUp) {
  const { project } = useSupervisor();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const { session } = item;
  const isFollowing = item.status === "running" && !item.note;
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
}

/** 卡片上的一行：这条跟进项现在最该知道的事。 */
export function useSummary(item: FollowUp): {
  readonly label: string;
  readonly text: string;
} {
  const { engine, project } = useSupervisor();
  useLiveProgress(item);
  // 挡着它的也可能是别的会话，会话活动变化时跟着更新。
  useRegisteredSnapshot(project.sessions.activity, (state) => state?.entries);
  switch (item.status) {
    case "proposed":
      // 和名称一样时不再写一遍。
      return { label: "目标", text: item.goal === item.title ? "" : item.goal };
    case "queued":
      return {
        label: "等待",
        text: engine.blockerOf(item)?.title ?? "前面的工作",
      };
    case "running":
      return {
        label: "进展",
        text: engine.progressOf(item) || engine.doingOf(item) || "正在执行",
      };
    case "attention":
      return item.isAsking
        ? { label: "问题", text: item.note }
        : item.attention === "waiting"
          ? {
              label: "等待",
              text: item.run ? item.note : "会话在等你授权或回答",
            }
          : {
              label: item.attention === "stalled" ? "情况" : "原因",
              text: item.note,
            };
    case "review":
      return {
        label: item.result?.isReported ? "结果" : "最后说",
        text: item.result?.text || "没有回复",
      };
    case "paused":
      return { label: "停在", text: item.note };
    case "done":
      return {
        label: item.outcome === "completed" ? "结果" : "放弃前",
        text: item.result?.text || item.note || "还没开始",
      };
  }
}
