/**
 * 给 Supervisor 的对话记账：执行它的工具时记一条，看到它用 Agent 自带的工具
 * 改文件或运行命令时也记一条。只依赖各 Agent 共用的协议，不区分是哪一个。
 */
import type { AcpSessionEvent } from "../../acpRuntime/events.ts";
import type { ProjectService } from "../../project/service.ts";
import type { TaskBoardService } from "../../taskBoard/service.ts";
import type { ConversationTarget } from "../../taskBoard/types.ts";
import { planText, type FollowUp } from "../followUps/state.ts";
import type {
  Ledger,
  LedgerChange,
  LedgerRecord,
  LedgerTrigger,
} from "./ledger.ts";

const toolTitles: Readonly<Record<string, string>> = {
  board_list_tasks: "查看任务看板",
  board_get_task: "查看任务",
  board_list_projects: "查看项目",
  board_create_task: "新建任务",
  board_update_task: "修改任务",
  board_move_task: "移动任务",
  board_dispatch_task: "把任务整理成跟进项",
  session_find: "查找会话",
  session_read: "读会话内容",
  session_ask: "向会话的副本提问",
  session_ask_result: "取提问的回答",
  workflow_list: "查看工作流",
  follow_up_list: "查看跟进项",
  follow_up_get: "查看跟进项详情",
  follow_up_propose: "提出跟进项",
  follow_up_update: "修改跟进项",
  follow_up_decide: "决定跟进项下一步",
  schedule_list: "查看定时任务",
  schedule_save: "设定时任务",
};
const changingTools: ReadonlySet<string> = new Set([
  "board_create_task",
  "board_update_task",
  "board_move_task",
  "board_dispatch_task",
  "follow_up_propose",
  "follow_up_update",
  "follow_up_decide",
  "schedule_save",
]);
/** 没人在场时不做的：改看板和定时任务，把建议写进结果就行。 */
const attendedTools: ReadonlySet<string> = new Set([
  "board_create_task",
  "board_update_task",
  "board_move_task",
  "schedule_save",
]);
/** Agent 自带工具里值得记的几类，是 ACP 统一的分类。 */
const seenKinds: Readonly<Record<string, string>> = {
  edit: "改文件",
  delete: "删除文件",
  move: "移动文件",
  execute: "运行命令",
};
const decisionTitles: Readonly<Record<string, string>> = {
  continue: "让会话接着做",
  complete: "结束跟进项",
  ask_user: "交给你决定",
  wait: "继续等会话",
};
const titleOf = (name: string, args: Readonly<Record<string, unknown>>) =>
  (name === "follow_up_decide" && decisionTitles[String(args.decision)]) ||
  (toolTitles[name] ?? name);
const columns = { todo: "待办", doing: "进行中", done: "已完成" } as const;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;
const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** 应用给 Supervisor 的工具已经在执行时记过；各 Agent 会给名称加不同的前缀。 */
const isOwnTool = (name: string | undefined) =>
  name !== undefined &&
  (/aaw[-_]task[-_]board/.test(name) ||
    /^(board|session|follow_up|workflow|ledger|schedule)_[a-z_]+$/.test(name));

type Snapshot = ReadonlyMap<
  string,
  { readonly title: string; readonly fields: Readonly<Record<string, string>> }
>;

interface Seen {
  readonly label: string;
  title: string;
  input: string;
  record: Promise<LedgerRecord | undefined>;
}

export function createRecorder(deps: {
  readonly ledger: Ledger;
  readonly sessions: Pick<ProjectService["sessions"], "readLiveSession">;
  readonly tasks: () => ReturnType<
    TaskBoardService["store"]["getState"]
  >["tasks"];
  readonly followUps: () => readonly FollowUp[];
  readonly schedules: () => ReadonlyMap<
    string,
    {
      readonly title: string;
      readonly fields: Readonly<Record<string, string>>;
    }
  >;
  readonly agentId: () => string;
  /** 正在看的跟进项在哪个执行环境里做，记替人做的决定时写上。 */
  readonly environmentOf?: (followUpId: string) => string | undefined;
}) {
  const { ledger } = deps;

  /** 人在这段对话里说过的话；到点自动发出的第一句不算。 */
  const userMessages = (target: ConversationTarget): readonly string[] =>
    (deps.sessions.readLiveSession?.(target)?.items ?? [])
      .flatMap((item) =>
        item.kind === "user" ? [item.display?.visible || item.text] : [],
      )
      .slice(target.origin ? 1 : 0);

  /** 到点自动开始、还没有人来说过话。 */
  const isUnattended = (target: ConversationTarget) =>
    target.origin !== undefined && !userMessages(target).length;

  function triggerOf(target: ConversationTarget): LedgerTrigger | undefined {
    const messages = userMessages(target);
    const text = messages.at(-1);
    if (target.origin && text === undefined)
      return {
        id: `run:${target.origin.id}`,
        text: target.origin.title,
        ...(target.origin.followUpId
          ? { followUpId: target.origin.followUpId }
          : { isScheduled: true as const }),
        agentId: deps.agentId(),
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
      };
    return text === undefined
      ? undefined
      : {
          id: `${target.sessionId}#${messages.length}`,
          text: clip(text, 400),
          agentId: deps.agentId(),
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        };
  }

  const tasks = (): Snapshot =>
    new Map(
      deps.tasks().map((task) => [
        task.id,
        {
          title: task.title,
          fields: {
            名称: task.title,
            备注: task.notes,
            项目: task.project ?? "",
            状态: columns[task.column],
            开始日: task.startDate ?? "",
            截止日: task.dueDate ?? "",
          },
        },
      ]),
    );
  const followUps = (): Snapshot =>
    new Map(
      deps.followUps().map((item) => [
        item.id,
        {
          title: item.title,
          fields: {
            名称: item.title,
            目标: item.goal,
            完成标准: item.criteria,
            项目: item.project ?? "",
            安排: planText(item),
            理由: item.reason,
          },
        },
      ]),
    );

  function compare(
    kind: LedgerChange["kind"],
    before: Snapshot,
    after: Snapshot,
    /** 工具点名的那一条；这期间别人改的不算在它头上。 */
    only: unknown,
  ): readonly LedgerChange[] {
    return [...after].flatMap(([id, next]) => {
      const previous = before.get(id);
      if (previous && id !== only) return [];
      const fields = Object.entries(next.fields)
        .map(([name, value]) => ({
          name,
          before: clip(previous?.fields[name] ?? "", 1000),
          after: clip(value, 1000),
        }))
        .filter((field) => field.before !== field.after);
      return fields.length
        ? [
            {
              kind,
              id,
              title: next.title,
              ...(previous ? {} : { isNew: true as const }),
              fields,
            },
          ]
        : [];
    });
  }

  /** 执行一次工具并记账。会改动东西的先记再做，记不进去就不做；run 拿到先记下的那一条。 */
  async function record(
    call: {
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
    },
    target: ConversationTarget,
    run: (started?: LedgerRecord) => Promise<string>,
  ): Promise<string> {
    function decisionOf(
      args: Readonly<Record<string, unknown>>,
      target: ConversationTarget,
    ): Pick<LedgerRecord, "basis" | "category" | "environment" | "decision"> {
      const said = (value: unknown) =>
        typeof value === "string" && value.trim()
          ? clip(value.trim(), 400)
          : undefined;
      const basis = said(args.basis);
      const category = said(args.category);
      const followUpId = triggerOf(target)?.followUpId;
      const environment = followUpId && deps.environmentOf?.(followUpId);
      const decision = (["continue", "complete", "ask_user"] as const).find(
        (value) => value === args.decision,
      );
      return {
        ...(decision ? { decision } : {}),
        ...(basis ? { basis } : {}),
        ...(category && args.decision !== "wait" ? { category } : {}),
        ...(environment ? { environment } : {}),
      };
    }
    const { name, args } = call;
    if (attendedTools.has(name) && isUnattended(target))
      throw new Error(
        "用户现在不在，自动运行时不改看板和定时任务。把建议写进结果，等用户决定",
      );
    const entry = {
      by: "supervisor" as const,
      source: "tool" as const,
      title: titleOf(name, args),
      trigger: triggerOf(target),
      input: clip(JSON.stringify(args), 2000),
      ...(name === "follow_up_decide" ? decisionOf(args, target) : {}),
    };
    if (!changingTools.has(name)) {
      const keep = (status: "done" | "failed", output: string) =>
        void ledger
          .create({ ...entry, status, output: clip(output, 600) })
          .catch(() => undefined);
      try {
        const output = await run();
        keep("done", output);
        return output;
      } catch (cause) {
        keep("failed", reasonOf(cause));
        throw cause;
      }
    }
    const started = await ledger
      .create({ ...entry, status: "started", isAction: true })
      .catch((cause: unknown) => {
        throw new Error(`没有执行，${reasonOf(cause)}`, { cause });
      });
    const before = {
      tasks: tasks(),
      followUps: followUps(),
      schedules: deps.schedules(),
    };
    const finish = (status: "done" | "failed", output: string) =>
      ledger.finish(started, {
        status,
        output: clip(output, 600),
        // 中途失败时，前面的改动可能已经生效。
        changes: [
          ...compare("task", before.tasks, tasks(), args.taskId),
          ...compare("followUp", before.followUps, followUps(), args.id),
          ...compare("schedule", before.schedules, deps.schedules(), args.id),
        ],
      });
    let output: string;
    try {
      output = await run(started);
    } catch (cause) {
      await finish("failed", reasonOf(cause));
      throw cause;
    }
    await finish("done", output);
    return output;
  }

  const watching = new Map<string, Seen>();

  /** Agent 自带工具的改动和命令：程序看到什么就记什么。 */
  function observe(event: AcpSessionEvent, target: ConversationTarget) {
    if (event.type !== "tool_call" && event.type !== "tool_call_update") return;
    const key = `${event.sessionId}#${event.toolCallId}`;
    const input =
      event.rawInput === undefined || event.rawInput === null
        ? ""
        : clip(JSON.stringify(event.rawInput), 2000);
    const status =
      event.status === "completed"
        ? "done"
        : event.status === "failed"
          ? "failed"
          : "started";
    let seen = watching.get(key);
    const isNew = !seen;
    if (!seen) {
      const label = seenKinds[event.kind ?? ""];
      if (!label || isOwnTool(event.toolName) || isOwnTool(event.title)) return;
      seen = {
        label,
        title: "",
        input: "",
        record: Promise.resolve(undefined),
      };
      watching.set(key, seen);
    }
    const hasInput = input !== "" && input !== "{}" && input !== seen.input;
    if (hasInput) seen.input = input;
    if (event.title) seen.title = event.title;
    // 中间的进度不写盘，只在内容变了和结束时补一次。
    if (!isNew && status === "started" && !hasInput) return;
    const detail = {
      title: seen.title
        ? `${seen.label}：${clip(seen.title, 200)}`
        : seen.label,
      ...(seen.input ? { input: seen.input } : {}),
      status,
    } as const;
    seen.record = isNew
      ? ledger
          .create({
            by: "supervisor",
            source: "seen",
            isAction: true,
            trigger: triggerOf(target),
            ...detail,
          })
          .catch(() => undefined)
      : seen.record.then((saved) => saved && ledger.finish(saved, detail));
    if (status !== "started") watching.delete(key);
  }

  /** 人撤销了 Supervisor 这一轮对看板的改动。 */
  const noteUndone = (count: number, target: ConversationTarget) =>
    void ledger
      .create({
        by: "user",
        source: "tool",
        title: `撤销 ${count} 项任务的改动`,
        status: "done",
        isAction: true,
        trigger: triggerOf(target),
      })
      .catch(() => undefined);

  return {
    record,
    observe,
    noteUndone,
    triggerOf,
    userMessages,
    isUnattended,
  };
}

export type Recorder = ReturnType<typeof createRecorder>;
