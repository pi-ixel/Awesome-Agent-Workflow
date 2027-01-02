/** 定时任务工具：替用户记下到点要做的事，到点由记的那个来做。和人在界面上建的是同一份。 */
import type {
  ScheduledTask,
  ScheduledTasksService,
  TaskSchedule,
  TaskTrigger,
} from "../../scheduledTasks/service.ts";
import { executorOf } from "../schedules/executor.ts";
import type { Caller } from "./caller.ts";

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
const clock = (at: number) =>
  new Date(at).toLocaleString("zh-CN", { hour12: false });
/** 交给 Supervisor 的只按时间触发。 */
const isTimed = (schedule: TaskTrigger): schedule is TaskSchedule =>
  schedule.kind === "once" ||
  schedule.kind === "daily" ||
  schedule.kind === "weekly";
const statusLabel = {
  running: "正在运行",
  waiting: "等用户处理",
  success: "完成",
  failed: "没做成",
  missed: "错过",
  skipped: "跳过",
  interrupted: "中断",
} as const;

function daysOf(value: unknown): readonly number[] {
  if (!Array.isArray(value) || !value.length)
    throw new Error("每周重复时用 weekdays 给出星期几，1 到 7，7 是周日");
  return [
    ...new Set(
      value.map((day: unknown) => {
        if (
          typeof day !== "number" ||
          !Number.isInteger(day) ||
          day < 1 ||
          day > 7
        )
          throw new Error("weekdays 只能填 1 到 7，7 是周日");
        return day % 7;
      }),
    ),
  ];
}

/** 没给的部分沿用原来的。 */
export function scheduleOf(
  args: Readonly<Record<string, unknown>>,
  current: TaskSchedule | undefined,
): TaskSchedule {
  const repeat = text(args.repeat) || current?.kind;
  const time = text(args.time) || current?.time || "";
  const timeZone = "local";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new Error("time 用 24 小时制的 HH:MM，例如 18:00");
  if (repeat === "daily") return { kind: "daily", time, timeZone };
  if (repeat === "weekly")
    return {
      kind: "weekly",
      time,
      timeZone,
      weekdays:
        args.weekdays === undefined && current?.kind === "weekly"
          ? current.weekdays
          : daysOf(args.weekdays),
    };
  if (repeat === "once") {
    const date =
      text(args.date) || (current?.kind === "once" ? current.date : "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw new Error("只做一次时用 date 给出日期，格式 YYYY-MM-DD");
    return { kind: "once", time, timeZone, date };
  }
  throw new Error("repeat 填 once、daily 或 weekly");
}

export function createScheduleTools(deps: {
  readonly scheduledTasks: Pick<
    ScheduledTasksService,
    "store" | "save" | "change" | "scheduleText" | "nextAt"
  >;
  /** 新记下一个：对话里看得到，也能撤回。 */
  readonly onAdded?: (task: ScheduledTask, caller: Caller) => Promise<void>;
}) {
  const { scheduledTasks } = deps;
  const tasksOf = (executor: string) =>
    scheduledTasks.store
      .getState()
      .tasks.filter((task) => task.executor === executor && !task.deleted);
  const nextText = (task: ScheduledTask) => {
    const next = scheduledTasks.nextAt(task);
    return next === null ? "不再触发" : `下次 ${clock(next)}`;
  };

  function list(executor: string): string {
    const { runs } = scheduledTasks.store.getState();
    const all = tasksOf(executor);
    if (!all.length) return "还没有定时任务。";
    return all
      .map((task) => {
        const latest = runs.find((run) => run.taskId === task.id);
        return [
          `- [${task.id}] ${task.name}（${scheduledTasks.scheduleText(task.schedule)}，${task.enabled ? nextText(task) : "已停用"}）`,
          `  要求：${task.prompt}`,
          ...(latest
            ? [
                `  最近一次：${clock(latest.at)} ${statusLabel[latest.status]}${latest.error ? `，${latest.error}` : ""}`,
              ]
            : []),
        ].join("\n");
      })
      .join("\n");
  }

  async function save(
    args: Readonly<Record<string, unknown>>,
    executor: string,
    caller: Caller,
  ): Promise<string> {
    const id = text(args.id);
    const current = id
      ? tasksOf(executor).find((task) => task.id === id)
      : undefined;
    if (id && !current) throw new Error(`没有找到定时任务：${id}`);
    const name = text(args.name) || current?.name || "";
    const prompt = text(args.request) || current?.prompt || "";
    if (!name || !prompt) throw new Error("请写明 name 和 request");
    const schedule = scheduleOf(
      args,
      current && isTimed(current.schedule) ? current.schedule : undefined,
    );
    const savedId = await scheduledTasks.save(
      {
        name,
        prompt,
        executor,
        project: "",
        agent: "",
        schedule,
        notifications: current?.notifications ?? "all",
      },
      current?.id,
    );
    if (typeof args.isEnabled === "boolean")
      await scheduledTasks.change(savedId, { enabled: args.isEnabled });
    const saved = tasksOf(executor).find((task) => task.id === savedId);
    if (!saved) throw new Error("定时任务没有保存");
    if (!current) await deps.onAdded?.(saved, caller);
    return `已保存：${saved.name}，${scheduledTasks.scheduleText(saved.schedule)}，${saved.enabled ? nextText(saved) : "已停用"}\nID：${saved.id}`;
  }

  async function remove(
    args: Readonly<Record<string, unknown>>,
    executor: string,
  ): Promise<string> {
    const id = text(args.id);
    const task = tasksOf(executor).find((item) => item.id === id);
    if (!task) throw new Error(`没有找到定时任务：${id || "（没写 id）"}`);
    await scheduledTasks.change(task.id, { deleted: true });
    return `已经去掉「${task.name}」，以后不再到点做。`;
  }

  return (
    name: string,
    args: Readonly<Record<string, unknown>>,
    caller: Caller,
  ): Promise<string> => {
    const executor = executorOf(caller.bot?.id);
    switch (name) {
      case "schedule_list":
        return Promise.resolve(list(executor));
      case "schedule_save":
        return save(args, executor, caller);
      case "schedule_delete":
        return remove(args, executor);
      default:
        return Promise.reject(new Error(`未知工具：${name}`));
    }
  };
}

export const isScheduleTool = (name: string) => name.startsWith("schedule_");
