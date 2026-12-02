/** 看板各视图共用的数据钩子与小工具：项目名、会话活动、会话标题、列名。 */
import { useEffect, useMemo, useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type { ProjectService } from "../../project/service.ts";
import type {
  Board,
  BoardTask,
  TaskColumn,
  TaskSessionLink,
} from "../board/state.ts";
import {
  addDays,
  moveDueTo,
  shiftDates,
  toDateKey,
  type DateKey,
} from "../board/dates.ts";
import { indexActivity, type ActivityLookup } from "../board/sessionStatus.ts";
import type { ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import type { useMenuController } from "../../../shared/ui/useMenuController.ts";
export const columnLabel: Readonly<Record<TaskColumn, string>> = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
};

/** 已知项目（当前、置顶、最近）与显示名。 */
export function useProjects(project: ProjectService) {
  const workspace = useRegisteredSnapshot(
    project.projects.workspace,
    (state) => state,
  );
  return useMemo(() => {
    const paths = Array.from(
      new Map(
        [
          workspace?.activePath,
          workspace?.selectedPath,
          ...(workspace?.pinnedPaths ?? []),
          ...(workspace?.recentWorkspaces.map((entry) => entry.path) ?? []),
        ]
          .filter((path): path is string => Boolean(path))
          .map((path) => [pathKey(path), path]),
      ).values(),
    );
    const name = (path: string) =>
      workspace?.projectFolders?.[pathKey(path)]?.name || basenameOf(path);
    return {
      paths,
      name,
      active: workspace?.activePath ?? workspace?.selectedPath ?? null,
    };
  }, [workspace]);
}

/** 会话活动的查找函数（侧栏会话圆点用的同一份）。 */
export function useActivity(project: ProjectService): ActivityLookup {
  const entries = useRegisteredSnapshot(
    project.sessions.activity,
    (state) => state?.entries,
  );
  return useMemo(() => indexActivity(entries ?? {}), [entries]);
}

/** 会话列表里的当前标题；列表没有时用关联时记下的标题。 */
export function useSessionTitle(project: ProjectService) {
  const catalog = useRegisteredSnapshot(
    project.sessions.catalog,
    (state) => state,
  );
  return useMemo(() => {
    const titles = new Map<string, string>();
    if (catalog?.agentKey) {
      for (const [path, sessions] of Object.entries(catalog.sessionsByPath))
        for (const session of sessions)
          if (session.title)
            titles.set(
              JSON.stringify([catalog.agentKey, pathKey(path), session.id]),
              session.title,
            );
    }
    return (link: TaskSessionLink) =>
      titles.get(
        JSON.stringify([
          link.agentKey,
          pathKey(link.workspacePath),
          link.sessionId,
        ]),
      ) ||
      link.title ||
      "未命名会话";
  }, [catalog]);
}

/** 最近关联的会话（卡片上直达的那一个）。 */
export const latestSession = (task: BoardTask): TaskSessionLink | undefined =>
  task.sessions.reduce<TaskSessionLink | undefined>(
    (latest, link) =>
      !latest || link.linkedAt >= latest.linkedAt ? link : latest,
    undefined,
  );

export const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

type OpenMenu = ReturnType<typeof useMenuController>["open"];

/**
 * 新建会话处理（交给 Agent）：任务挂了项目就直接发；没挂项目时在按钮旁弹出项目选择，选中即发。
 */
export function useSendToAgent({
  dispatch,
  projects,
  openMenu,
  onError,
}: {
  readonly dispatch: (taskId: string, workspacePath?: string) => Promise<void>;
  readonly projects: ReturnType<typeof useProjects>;
  readonly openMenu: OpenMenu;
  readonly onError: (promise: Promise<unknown>) => void;
}) {
  return (task: BoardTask, trigger: HTMLElement | null) => {
    if (task.project || !trigger) {
      onError(dispatch(task.id));
      return;
    }
    const entries: ContextMenuEntry[] = projects.paths.map((path) => ({
      id: path,
      label: projects.name(path),
      description: path,
      isLabelSingleLine: true,
      onSelect: () => onError(dispatch(task.id, path)),
    }));
    openMenu("send-project", "在哪个项目里做", entries, {
      trigger,
      side: "bottom",
      align: "end",
    });
  };
}

/** 今天的日期；过了零点、或窗口重新回到前台时跟着变。 */
export function useToday(): DateKey {
  const [today, setToday] = useState(() => toDateKey(new Date()));
  useEffect(() => {
    const refresh = () => setToday(toDateKey(new Date()));
    const now = new Date();
    const midnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    );
    const timer = window.setTimeout(
      refresh,
      midnight.getTime() - now.getTime() + 1000,
    );
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [today]);
  return today;
}

/** 右键菜单里的排期操作：今天到期、明天到期、推迟、清除日期。 */
export function dateMenuEntries(
  task: BoardTask,
  board: Board,
  today: DateKey,
  onError: (promise: Promise<unknown>) => void,
): ContextMenuEntry[] {
  const set = (dates: Parameters<Board["setDates"]>[1]) =>
    onError(board.setDates(task.id, dates));
  return [
    {
      id: "due-today",
      label: "今天到期",
      onSelect: () => set(moveDueTo(task, today)),
    },
    {
      id: "due-tomorrow",
      label: "明天到期",
      onSelect: () => set(moveDueTo(task, addDays(today, 1))),
    },
    ...(task.dueDate
      ? ([
          {
            id: "postpone-day",
            label: "推迟一天",
            onSelect: () => set(shiftDates(task, 1)),
          },
          {
            id: "postpone-week",
            label: "推迟一周",
            onSelect: () => set(shiftDates(task, 7)),
          },
          {
            id: "clear-dates",
            label: "清除日期",
            onSelect: () => set({ startDate: null, dueDate: null }),
          },
        ] satisfies ContextMenuEntry[])
      : []),
  ];
}
