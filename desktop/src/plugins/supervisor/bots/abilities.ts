/** 一个 Bot 能做什么、怎么做事，写给用户看：和它手上实际的工具、实际的流程一一对应。 */
import { hasTool, mainBot, type Bot, type BotTool } from "./model.ts";
import { toolTexts } from "./library.ts";

export interface Ability {
  readonly name: string;
  readonly about: string;
  readonly limit: string;
  /** 可以停用的，对应哪项工具；没有的始终启用。 */
  readonly tool?: BotTool;
}

/** 停用之后还剩什么。 */
const offLimits: Readonly<Record<BotTool, string>> = {
  sessions: "停用时不检索历史会话",
  works: "停用时不新建会话",
  files: "停用时不写入任何文件",
  commands: "停用时仅运行只读命令",
  board: "停用时不访问任务看板",
};

/** 停用后靠 Agent 自己遵守的那几项，写明应用不拦截。 */
export function softNote(bot: Pick<Bot, "id" | "tools">): string {
  if (bot.id === mainBot) return "";
  const names = (["files", "commands"] as const)
    .filter((tool) => !hasTool(bot, tool))
    .map((tool) => toolTexts[tool].name);
  return names.length
    ? `${names.join("、")}停用后由 Agent 遵守，应用不强制拦截；越界时在对话中标明。`
    : "";
}

const optional = (bot: Pick<Bot, "tools">, tool: BotTool): Ability => {
  const { name, about, limit } = toolTexts[tool];
  return {
    name,
    about,
    limit: hasTool(bot, tool) ? limit : offLimits[tool],
    tool,
  };
};

export function abilitiesOf(
  bot: Pick<Bot, "id" | "tools">,
): readonly Ability[] {
  const isMain = bot.id === mainBot;
  const hasWorks = isMain || hasTool(bot, "works");
  return [
    {
      name: "事项管理",
      about: "记录目标与完成标准，逐条核对证据，提交验收",
      limit: "没有证据的标准不记为完成",
    },
    {
      name: "项目查阅",
      about: "读取项目文件，运行只读命令",
      limit: "已排除的项目除外",
    },
    ...(isMain
      ? [
          {
            name: toolTexts.works.name,
            about: toolTexts.works.about,
            limit: toolTexts.works.limit,
          },
          {
            name: "Bot 管理",
            about: "新建、评估和改进 Bot",
            limit: "改进内容注明原因，可撤回",
          },
        ]
      : [optional(bot, "works")]),
    ...(hasWorks
      ? [
          {
            name: "工作流",
            about: "查看可用的工作流，并用于执行工作",
            limit: isMain ? "运行中的工作流由你处理" : "随会话执行一并启停",
          },
        ]
      : []),
    {
      name: "定时任务",
      about: "新建、修改和停用定时任务",
      limit: "仅在你提出要求时进行",
    },
    {
      name: "配置调整",
      about: "根据你的纠正更新自身的规则和工作方法",
      limit: "每次修改都在对话中列出，可撤回",
    },
    {
      name: "操作许可",
      about: "申请许可，并登记自行执行的操作",
      limit: "删除、推送、对外发送、花钱须先征得同意",
    },
    optional(bot, "sessions"),
    ...(isMain ? [] : [optional(bot, "files"), optional(bot, "commands")]),
    optional(bot, "board"),
  ];
}

export interface WorkStep {
  readonly name: string;
  readonly about: string;
  /** 这一步需要用户参与。 */
  readonly isYours?: true;
}

/** 一项工作从开始到结束怎么走；needsAcceptance 是要不要用户验收。 */
export function workStepsOf(
  bot: Pick<Bot, "id" | "tools">,
  { main, needsAcceptance }: { main: string; needsAcceptance: boolean },
): readonly WorkStep[] {
  if (bot.id === mainBot)
    return [
      { name: "确认需求", about: "查阅项目与历史会话，明确目标和约束" },
      {
        name: "确认方案",
        about: "列出完成标准和执行安排，经你同意后开始",
        isYours: true,
      },
      {
        name: "安排执行",
        about: "交由会话、工作流或 Bot 执行；同一项目的修改依次进行",
      },
      {
        name: "核对证据",
        about: "对照完成标准核对命令输出和文件内容，不符合的退回修改",
      },
      {
        name: "交付前审查",
        about:
          "仅限涉及资金、数据、权限或对外发送的工作，由未参与的会话审查。回复“直接交”可跳过",
      },
      needsAcceptance
        ? {
            name: "验收",
            about: "提交结果、依据和未验证的内容，由你确认完成",
            isYours: true,
          }
        : { name: "完成", about: "全部标准均有证据后结束，并汇报结果" },
    ];
  return [
    {
      name: "接收工作",
      about: `来自 ${main} 的分派，或你在对话中直接交代`,
    },
    hasTool(bot, "works")
      ? {
          name: "安排执行",
          about: "交由会话执行，不直接修改项目代码",
        }
      : { name: "独立完成", about: "查阅资料后直接完成，不新建会话" },
    {
      name: "核对结果",
      about: "对照完成标准逐条核对，缺少信息时提出问题",
    },
    {
      name: "交付前审查",
      about:
        "你直接交代的工作涉及资金、数据、权限或对外发送时，由未参与的会话审查。回复“直接交”可跳过",
    },
    needsAcceptance
      ? {
          name: "验收",
          about: `每项结果先由你确认；${main} 分派的随后交回`,
          isYours: true,
        }
      : {
          name: "交付",
          about: `${main} 分派的交回核对，你直接交代的由你确认`,
        },
  ];
}
