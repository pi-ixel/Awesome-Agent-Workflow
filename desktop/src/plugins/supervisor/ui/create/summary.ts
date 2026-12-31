/** 五步各配成了什么样，一步几行字：预览、起草进度和创建前的确认都用它。 */
import type { TaskSchedule } from "../../../scheduledTasks/service.ts";
import type { DraftTimer } from "../../bots/advisor.ts";
import { skillText, toolTexts } from "../../bots/library.ts";
import type { BotSkill, BotTool } from "../../bots/model.ts";

export interface Configured {
  readonly duty: string;
  readonly takes: readonly string[];
  readonly leaves: readonly string[];
  readonly skills: readonly BotSkill[];
  readonly tools: readonly BotTool[];
  readonly rules: readonly string[];
  readonly asks: readonly string[];
  readonly timers: readonly DraftTimer[];
}

export const summaryOf = (
  { duty, takes, leaves, skills, tools, rules, asks, timers }: Configured,
  scheduleText: (schedule: TaskSchedule) => string,
): readonly (readonly string[])[] => [
  [
    duty,
    takes.length ? `负责 ${takes.join("、")}` : "",
    leaves.length ? `不负责 ${leaves.join("、")}` : "",
  ].filter(Boolean),
  [
    [
      ...skills.map((skill) => skillText(skill)?.name ?? ""),
      ...tools.map((tool) => toolTexts[tool].name),
    ]
      .filter(Boolean)
      .join("、") || "未选择工作方法和能力",
  ],
  [rules.join("；") || "仅遵守所有 Bot 共用的规则"],
  [
    asks.length
      ? `需要你确认：${asks.join("、")}`
      : "需要你确认：删除、推送、对外发送、花钱",
  ],
  [
    timers
      .map(({ schedule, name }) => `${scheduleText(schedule)} ${name}`)
      .join("；") || "无定时任务，收到分派时开始工作",
  ],
];
