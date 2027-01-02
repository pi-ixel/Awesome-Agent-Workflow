/**
 * 给 Supervisor 的对话记账：执行它的工具时记一条，看到它用 Agent 自带的工具
 * 改文件或运行命令时也记一条。只依赖各 Agent 共用的协议，不区分是哪一个。
 */
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type { Caller } from "../agent/caller.ts";
import type { BoardTask } from "../board/source.ts";
import { positionText } from "../bots/prompt.ts";
import type { Bot } from "../bots/model.ts";
import { howText, type Matter } from "../matters/model.ts";
import {
  choiceOf,
  type Ledger,
  type LedgerChange,
  type LedgerRecord,
  type LedgerTrigger,
} from "./ledger.ts";

export const toolTitles: Readonly<Record<string, string>> = {
  board_list_tasks: "查看任务看板",
  board_get_task: "查看任务",
  board_list_projects: "查看项目",
  board_create_task: "新建任务",
  board_update_task: "修改任务",
  board_move_task: "移动任务",
  project_list: "查看项目",
  session_find: "查找会话",
  session_read: "读会话内容",
  session_ask: "向会话的副本提问",
  session_ask_result: "取提问的回答",
  workflow_list: "查看工作流",
  guide_read: "读做事方法",
  matter_list: "查看事项",
  matter_get: "查看事项记录",
  matter_open: "记下一件事",
  matter_update: "修改事项",
  matter_start: "开始事项",
  matter_check: "核对完成标准",
  matter_ask: "请示",
  matter_end: "结束事项",
  work_add: "再安排一份",
  work_evidence: "查证据",
  work_say: "交代一句",
  work_done: "收下一份",
  work_stop: "叫停一份",
  schedule_list: "查看定时任务",
  schedule_save: "设定时任务",
  schedule_delete: "去掉定时任务",
  config_update: "改了设置",
  bot_read: "看 Bot 做得怎样",
  bot_draft: "写 Bot 的稿子",
  bot_create: "新建 Bot",
  bot_improve: "改进 Bot",
  bot_manage: "管理 Bot",
  ledger_list: "查账本",
  ledger_review: "统计决定",
  ledger_request_permission: "申请许可",
  ledger_ask_first: "改先问用户的事",
  ledger_record: "登记动手做的事",
};
const changingTools: ReadonlySet<string> = new Set([
  "board_create_task",
  "board_update_task",
  "board_move_task",
  "matter_open",
  "matter_update",
  "matter_start",
  "matter_check",
  "matter_ask",
  "matter_end",
  "work_add",
  "work_say",
  "work_done",
  "work_stop",
  "schedule_save",
  "schedule_delete",
  "config_update",
  "bot_create",
  "bot_improve",
  "bot_manage",
]);
/** 到点自动开始、没人在场时不做的：把建议写进结果就行。 */
const attendedTools: ReadonlySet<string> = new Set([
  "board_create_task",
  "board_update_task",
  "board_move_task",
  "schedule_save",
  "schedule_delete",
]);
/** Agent 自带工具里值得记的几类，是 ACP 统一的分类。 */
const seenKinds: Readonly<Record<string, string>> = {
  edit: "改文件",
  delete: "删除文件",
  move: "移动文件",
  execute: "运行命令",
};
/** 替用户做了决定的几种工具；复盘按它们统计。 */
const decisionOf = (
  name: string,
  args: Readonly<Record<string, unknown>>,
): LedgerRecord["decision"] =>
  name === "matter_ask"
    ? "ask_user"
    : name === "work_say"
      ? // 只是让会话接着做、转达他说过的话，都不算替他定。
        choiceOf(args)
        ? "continue"
        : undefined
      : // 用户说了通过的，是他定的。
        name === "matter_end" && args.outcome === "completed" && !args.userSaid
        ? "complete"
        : undefined;
const columns = { todo: "待办", doing: "进行中", done: "已完成" } as const;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;
const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/**
 * 应用给 Supervisor 的工具叫什么；认不出时为空。
 * 各 Agent 会给名字加上服务名或别的前后缀，或把下划线换成空格。
 */
export function ownToolTitle(
  name: string | null | undefined,
): string | undefined {
  const [, written] =
    /^(?:MCP Tool |.*aaw[-_]supervisor[\W_]*)?([a-z]+(?:[ _][a-z]+)+)(?: \([^)]*\))?$/.exec(
      name?.trim() ?? "",
    ) ?? [];
  const tool = written?.replaceAll(" ", "_");
  return tool && Object.hasOwn(toolTitles, tool) ? toolTitles[tool] : undefined;
}
/** 哪个 Bot 做的；Supervisor 自己做的不写。 */
export const speaker = ({ bot }: Pick<Caller, "bot">) =>
  bot ? { bot: { id: bot.id, name: bot.name } } : {};

/** 应用给 Supervisor 的工具已经在执行时记过。 */
export const isOwnTool = (name: string | null | undefined) =>
  name != null &&
  (/aaw[-_]supervisor/.test(name) || ownToolTitle(name) !== undefined);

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
  /** 用户在这段对话里说过的话，旧的在前。 */
  readonly userMessages: (caller: Caller) => readonly string[];
  readonly tasks: () => readonly BoardTask[];
  readonly matters: () => readonly Matter[];
  readonly bots?: () => readonly Bot[];
  readonly schedules: () => ReadonlyMap<
    string,
    {
      readonly title: string;
      readonly fields: Readonly<Record<string, string>>;
    }
  >;
  readonly agentId: (threadId: string) => string;
  /** 事项在哪个执行环境里做，记替用户做的决定时写上。 */
  readonly environmentOf?: (matterId: string) => string | undefined;
}) {
  const { ledger } = deps;

  const { userMessages } = deps;
  const isUnattended = (caller: Caller) => caller.isUnattended;

  function triggerOf(caller: Caller): LedgerTrigger | undefined {
    const { turn, target, matterId } = caller;
    const messages = userMessages(caller);
    const own = {
      agentId: deps.agentId(caller.threadId),
      sessionId: target.sessionId,
      ...(matterId ? { matterId } : {}),
    };
    if (turn && turn.kind !== "user")
      return {
        id: `run:${turn.id ?? `${target.sessionId}#${messages.length}:${turn.text}`}`,
        text: clip(turn.text, 400),
        ...(turn.kind === "schedule" ? { isScheduled: true as const } : {}),
        ...own,
      };
    const text = messages.at(-1) ?? turn?.text;
    return text
      ? {
          id: `${target.sessionId}#${messages.length}`,
          text: clip(text, 400),
          ...own,
        }
      : undefined;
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
  const matters = (): Snapshot =>
    new Map(
      deps.matters().map((matter) => [
        matter.id,
        {
          title: matter.title,
          fields: {
            名称: matter.title,
            目标: matter.goal,
            完成标准: matter.criteria.map(({ text }) => text).join("\n"),
            已定: matter.decisions.map(({ text }) => text).join("\n"),
            安排: matter.works
              .map((work) => `${work.title}（${howText(work)}）`)
              .join("\n"),
          },
        },
      ]),
    );

  const bots = (): Snapshot =>
    new Map(
      (deps.bots?.() ?? []).map((bot) => [
        bot.id,
        {
          title: bot.name,
          fields: {
            定位: positionText(bot),
            规则: bot.rules.map(({ text }) => text).join("\n"),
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
    caller: Caller,
    run: (started?: LedgerRecord) => Promise<string>,
  ): Promise<string> {
    const { name, args } = call;
    if (attendedTools.has(name) && isUnattended(caller))
      throw new Error(
        "用户现在不在，自动运行时不改看板和定时任务。把建议写进结果，等用户决定",
      );
    const said = (value: unknown) =>
      typeof value === "string" && value.trim()
        ? clip(value.trim(), 400)
        : undefined;
    const decision = decisionOf(name, args);
    const matterId =
      (typeof args.matterId === "string" && args.matterId) ||
      (typeof args.id === "string" && name.startsWith("matter_") && args.id) ||
      caller.matterId;
    const environment =
      decision && matterId ? deps.environmentOf?.(matterId) : undefined;
    const choice = choiceOf(args);
    const basis =
      said(choice?.basis) ?? said(args.basis) ?? said(args.userSaid);
    const category = said(choice?.category) ?? said(args.category);
    const entry = {
      by: "supervisor" as const,
      ...speaker(caller),
      source: "tool" as const,
      title: toolTitles[name] ?? name,
      trigger: triggerOf(caller),
      input: clip(JSON.stringify(args), 2000),
      ...(decision ? { decision } : {}),
      ...(basis ? { basis } : {}),
      ...(decision && category ? { category } : {}),
      ...(environment ? { environment } : {}),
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
      matters: matters(),
      schedules: deps.schedules(),
      bots: bots(),
    };
    // 核对完要由用户验收的，是交给他，不是自己定的。
    const isHanded = () =>
      decision === "complete" &&
      deps.matters().some(({ waiting }) => waiting?.recordId === started.id);
    const finish = (status: "done" | "failed", output: string) =>
      ledger.finish(started, {
        status,
        output: clip(output, 600),
        ...(isHanded()
          ? {
              title: "请你验收",
              decision: "ask_user" as const,
              category: "做完验收",
            }
          : {}),
        // 中途失败时，前面的改动可能已经生效。
        changes: [
          ...compare("task", before.tasks, tasks(), args.taskId),
          ...compare("matter", before.matters, matters(), matterId),
          ...compare("schedule", before.schedules, deps.schedules(), args.id),
          ...(["config_update", "bot_improve", "bot_manage"].includes(name)
            ? [...before.bots.keys()].flatMap((id) =>
                compare("bot", before.bots, bots(), id),
              )
            : []),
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
  function observe(event: SessionEvent, caller: Caller) {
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
            ...speaker(caller),
            source: "seen",
            isAction: true,
            trigger: triggerOf(caller),
            ...detail,
          })
          .catch(() => undefined)
      : seen.record.then((saved) => saved && ledger.finish(saved, detail));
    if (status !== "started") watching.delete(key);
  }

  return {
    record,
    observe,
    triggerOf,
    userMessages,
    isUnattended,
  };
}

export type Recorder = ReturnType<typeof createRecorder>;
