/** 汇报箱里有什么：等用户处理的，和处理过的；能按谁、什么类型、哪个项目、什么时候筛。 */
import { useMemo } from "react";
import { useStore } from "zustand";
import type { TaskRun } from "../../../scheduledTasks/service.ts";
import { mainBot } from "../../bots/model.ts";
import {
  decisionContent,
  outcomeLabels,
  type LedgerRecord,
  type Permission,
} from "../../ledger/ledger.ts";
import {
  projectOf,
  sameProject,
  type Matter,
  type WaitingKind,
} from "../../matters/model.ts";
import { ownerOfExecutor } from "../../schedules/executor.ts";
import {
  useAsking,
  useInboxSummary,
  useSchedules,
  useSupervisor,
} from "../supervisorHooks.ts";

export const inboxKinds = [
  "start",
  "answer",
  "review",
  "allow",
  "report",
] as const;
export type InboxKind = (typeof inboxKinds)[number];
export const kindLabels: Readonly<Record<InboxKind, string>> = {
  start: "待确认",
  answer: "待回答",
  review: "待验收",
  allow: "待授权",
  report: "定时汇报",
};
const kindOfWaiting = (kind: WaitingKind | undefined): InboxKind =>
  kind === "start" || kind === "review"
    ? kind
    : kind === undefined || kind === "session"
      ? "allow"
      : "answer";

interface Common {
  readonly id: string;
  readonly kind: InboxKind;
  readonly at: number;
  /** 谁的；Supervisor 是 main。 */
  readonly botId: string;
  readonly project: string | null;
}
export type InboxItem = Common &
  (
    | { readonly type: "matter"; readonly matter: Matter }
    | { readonly type: "permission"; readonly permission: Permission }
    | { readonly type: "run"; readonly run: TaskRun; readonly name: string }
    | {
        /** 处理过的，收成一行。 */
        readonly type: "done";
        readonly title: string;
        /** 当时怎么回的。 */
        readonly result: string;
        readonly matterId?: string;
        readonly run?: TaskRun;
      }
  );

export interface InboxFilter {
  readonly who: readonly string[];
  readonly what: readonly string[];
  readonly project: string;
  /** 最近几天，0 只看今天；空的不限。 */
  readonly days: string;
}
export const noFilter: InboxFilter = {
  who: [],
  what: [],
  project: "",
  days: "",
};
export const isFiltering = ({ who, what, project, days }: InboxFilter) =>
  who.length > 0 || what.length > 0 || project !== "" || days !== "";

const dayMs = 86_400_000;
export const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
export function matches(item: InboxItem, filter: InboxFilter) {
  const { who, what, project, days } = filter;
  return (
    (!who.length || who.includes(item.botId)) &&
    (!what.length || what.includes(item.kind)) &&
    (!project || sameProject(item.project, project)) &&
    (days === "" || item.at >= startOfDay(Date.now()) - Number(days) * dayMs)
  );
}

/** 问过用户、他已经回了的一条。 */
function answeredOf(
  record: LedgerRecord,
  matterOf: (id: string) => Matter | undefined,
): InboxItem | undefined {
  if (record.decision !== "ask_user" || !record.outcome) return undefined;
  const matterId = record.changes?.[0]?.id ?? record.trigger?.matterId;
  const matter = matterId ? matterOf(matterId) : undefined;
  const { text } = decisionContent(record);
  return {
    type: "done",
    id: record.id,
    // 验收和回答都记成问过他；通过了的就是验收。
    kind: record.outcome === "accepted" ? "review" : "answer",
    at: record.at,
    botId: record.bot?.id ?? mainBot,
    project: matter ? projectOf(matter) : (record.project ?? null),
    title: matter?.title ?? text,
    result: record.said || outcomeLabels[record.outcome],
    ...(matterId ? { matterId } : {}),
  };
}

/** 用户决定过的一次申请；他在设置里直接写下的不算。 */
function decidedOf(item: Permission): InboxItem | undefined {
  if (item.isAsk || !item.sessionId || !item.decidedAt) return undefined;
  return {
    type: "done",
    id: item.id,
    kind: "allow",
    at: item.decidedAt,
    botId: item.bot ?? mainBot,
    project: item.project,
    title: item.action,
    result:
      item.status === "denied" ? "拒绝" : item.isOnce ? "允许一次" : "一直允许",
  };
}

const isPresent = <T>(item: T | undefined): item is T => item !== undefined;

export function useInboxItems() {
  const { matters, ledger } = useSupervisor();
  const { asks, pendingPermissions, freshRuns } = useInboxSummary();
  const asking = useAsking();
  const { tasks, runs } = useSchedules();
  const items = useStore(matters.store, (state) => state.items);
  const records = useStore(ledger.store, (state) => state.records);
  const permissions = useStore(ledger.store, (state) => state.permissions);
  return useMemo(() => {
    const ofRun = (run: TaskRun) => {
      const task = tasks.find(({ id }) => id === run.taskId);
      return {
        id: run.id,
        kind: "report" as const,
        at: run.at,
        botId: ownerOfExecutor(task?.executor ?? "") ?? mainBot,
        project: null,
        name: task?.name ?? "定时任务",
      };
    };
    const open: readonly InboxItem[] = [
      ...pendingPermissions.map((permission) => ({
        type: "permission" as const,
        id: permission.id,
        kind: "allow" as const,
        at: permission.askedAt,
        botId: permission.bot ?? mainBot,
        project: permission.project,
        permission,
      })),
      ...asks.map((matter) => ({
        type: "matter" as const,
        id: matter.id,
        kind: asking.includes(matter.id)
          ? ("allow" as const)
          : kindOfWaiting(matter.waiting?.kind),
        at: matter.waiting?.at ?? matter.updatedAt,
        botId: matter.owner ?? mainBot,
        project: projectOf(matter),
        matter,
      })),
      ...freshRuns.map((run) => ({ type: "run" as const, run, ...ofRun(run) })),
    ];
    const done: readonly InboxItem[] = [
      ...records
        .map((record) =>
          answeredOf(record, (id) => items.find((item) => item.id === id)),
        )
        .filter(isPresent),
      ...permissions.map(decidedOf).filter(isPresent),
      ...runs
        .filter(
          (run) =>
            !freshRuns.includes(run) &&
            (run.status === "success" || run.status === "failed"),
        )
        .map((run) => {
          const { name, ...common } = ofRun(run);
          return {
            type: "done" as const,
            ...common,
            title: name,
            result: run.status === "success" ? "已读" : "没做成",
            run,
          };
        }),
    ];
    return { open, done };
  }, [
    asks,
    asking,
    pendingPermissions,
    freshRuns,
    tasks,
    runs,
    items,
    records,
    permissions,
  ]);
}
