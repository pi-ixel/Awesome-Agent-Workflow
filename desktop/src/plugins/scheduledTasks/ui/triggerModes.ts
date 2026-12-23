/** 预制的触发方式：新建时选一种，每种带一份填好的示例。 */
import type { ComponentType } from "react";
import type { EventTrigger } from "../../../contracts/taskTriggers/types.ts";
import { ArrowDownToLineIcon, ClockIcon, FileTreeIcon, GlobeIcon, SparklesIcon, TerminalIcon } from "../../../shared/ui/icons.tsx";
import type { TaskTrigger } from "../scheduler/schedule.ts";
import { isEventTrigger } from "../events/trigger.ts";

export interface TriggerMode {
  readonly id: "time" | EventTrigger["kind"];
  readonly name: string;
  readonly use: string;
  readonly Icon: ComponentType<{ readonly className?: string }>;
  readonly blank: TaskTrigger;
  readonly example: TaskTrigger;
  readonly title: string;
  readonly prompt: string;
}

const morning = { kind: "daily", time: "09:00", timeZone: "local" } as const;

export const timeMode: TriggerMode = {
  id: "time", name: "到时间", use: "只和时间有关：日报、巡检、整理", Icon: ClockIcon,
  blank: morning, example: morning,
  title: "每日早报", prompt: "汇总昨天的会话和提交：做完了什么、还差什么、今天先做哪件。",
};

export const triggerModes: readonly TriggerMode[] = [
  {
    id: "http", name: "定时请求接口", use: "对方有接口可查：告警、工单、订单", Icon: GlobeIcon,
    blank: { kind: "http", url: "", key: "id", minutes: 10 },
    example: { kind: "http", url: "https://tickets.example.com/api/tickets?status=open", key: "id", minutes: 10 },
    title: "新工单先排查", prompt: "看懂工单描述，在代码里找到相关位置，写出可能的原因和处理建议。不要改代码。",
  },
  {
    id: "command", name: "定时运行命令", use: "有命令行工具可查：gh、git、npm", Icon: TerminalIcon,
    blank: { kind: "command", command: "", key: "id", minutes: 10 },
    example: { kind: "command", command: "gh issue list --json number,title,url,body", key: "number", minutes: 10 },
    title: "新 Issue 先分析", prompt: "先判断是缺陷还是需求。缺陷就在代码里找到原因，写清楚涉及的文件和修改思路。不要改代码，也不要回复 Issue。",
  },
  {
    id: "call", name: "由其他程序触发", use: "对方能运行命令：构建脚本、自己的应用", Icon: ArrowDownToLineIcon,
    blank: { kind: "call", name: "" },
    example: { kind: "call", name: "build-failed" },
    title: "构建失败自动排查", prompt: "读取失败日志，找到第一个真正的错误并在本地复现，说明原因和修改思路。",
  },
  {
    id: "folder", name: "监视文件夹", use: "文件夹里出现新文件：对账单、日志、导出", Icon: FileTreeIcon,
    blank: { kind: "folder", folder: "", pattern: "*.*" },
    example: { kind: "folder", folder: "C:\\对账", pattern: "*对账*.xlsx" },
    title: "新对账单自动核对", prompt: "打开新的对账单，和当月流水逐笔核对金额。列出对不上的条目和可能的原因，不要修改原文件。",
  },
  timeMode,
  {
    id: "script", name: "其他，让 AI 写脚本", use: "上面都不合适：群消息、邮件、网页", Icon: SparklesIcon,
    blank: { kind: "script", script: "", minutes: 5 },
    example: { kind: "script", script: "", minutes: 5 },
    title: "客户邮件先整理", prompt: "提取客户遇到的问题和环境信息，查出可能的原因，写一段回复草稿。不要发送。",
  },
];

export const modeOf = (trigger: TaskTrigger): TriggerMode =>
  isEventTrigger(trigger) ? triggerModes.find(({ id }) => id === trigger.kind) ?? timeMode : timeMode;
