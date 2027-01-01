/**
 * 把一份配置拼成工作说明：固定的身份和底线，加上它的定位、技能和规则。
 *
 * - Supervisor 常驻的只有眼前用得上的几份技能，其余列出名字，用到时再读；
 *   Bot 只做一类事，技能本来就少，全部带上，太长的才列出来；
 * - 手下有 Bot 时，Supervisor 的说明里才有分派和名单；一个都没建就和没有这回事一样；
 * - 按内容算出版本：应用升级、用户改了配置之后，下一句话会重新带上。
 */
import { fixedContent } from "../agent/content.ts";
import { digest } from "../agent/contentSection.ts";
import { inspectSkill, leadSkills, skillText } from "./library.ts";
import { weakText } from "./standing.ts";
import {
  hasTool,
  mainBot,
  mainDuty,
  mainName,
  type Bot,
  type BotRule,
  type BotSkill,
  type Pace,
} from "./model.ts";

/** 主对话、一件事自己的对话、到点另开的对话，和专门新建 Bot 的对话。 */
export type ThreadKind = "main" | "matter" | "run" | "create";

export interface PromptContext {
  readonly kind: ThreadKind;
  readonly bot: Bot;
  /** 所有 Bot 共用的规则。 */
  readonly common: readonly BotRule[];
  /** 接受分派的 Bot。 */
  readonly roster: readonly Bot[];
  /** Supervisor 定的：方案要不要等同意，交付前审查给哪些工作做。 */
  readonly pace?: Pick<Pace, "startMode" | "reviewMode">;
}

/** 和做法里写的默认情况不一样时才说。 */
const paceText = (pace: PromptContext["pace"]) =>
  [
    pace?.startMode === "direct"
      ? "用户选了「直接开始」：他让做的事，用 matter_open 记下后马上用 matter_start，不问要不要开始，userSaid 不填；再用几句话告诉他目标、完成标准和怎么安排，他随时能叫停。他只是提问、商量的，不算让做；不确定的内容会使结果相差较大时，仍然先问清再记。"
      : "",
    pace?.reviewMode === "all"
      ? "用户选了每件工作都做交付前审查，不只是难以挽回的：做好后程序会另找会话审查，照难以挽回的那样告诉他和处理。"
      : pace?.reviewMode === "none"
        ? "用户选了不做交付前审查：难以挽回的也不会另找会话审查，不要告诉他会审查；这类工作自己多核对一遍，在 attention 写明哪里要他留意。"
        : "",
  ]
    .filter(Boolean)
    .join("\n");

/** Supervisor 在各种对话里常驻的技能；其余用到时再读。 */
const carried: Readonly<Record<ThreadKind, readonly string[]>> = {
  main: ["assign", "discuss", "delegate"],
  matter: ["assign", "discuss", "delegate", "advance", "accept"],
  run: ["discuss"],
  create: ["create"],
};
/** Supervisor 自己的做法，给它或它自己补的，短的直接带上。 */
const ownChars = 3000;
/** Bot 的技能加起来超过这么长，后面的改为用到时再读。 */
const carriedChars = 6000;

/** 开着、现在用得上的技能；分派要手下有 Bot 才用得上。 */
const usable = ({ bot, roster }: Pick<PromptContext, "bot" | "roster">) =>
  bot.skills.filter(
    (skill) =>
      skill.isOn &&
      skill.id !== inspectSkill &&
      (skill.id !== "board" || hasTool(bot, "board")) &&
      skillText(skill) !== undefined &&
      (!leadSkills.includes(skill.id) ||
        (bot.id === mainBot && roster.length > 0)),
  );

function splitSkills(context: PromptContext): {
  readonly now: readonly BotSkill[];
  readonly later: readonly BotSkill[];
} {
  const skills = usable(context);
  if (context.bot.id === mainBot) {
    const wanted = carried[context.kind];
    let room = ownChars;
    const now = [
      ...wanted.flatMap((id) => skills.find((skill) => skill.id === id) ?? []),
      ...skills.filter((skill) => {
        if (!skill.own || wanted.includes(skill.id)) return false;
        room -= skill.own.text.length;
        return room >= 0;
      }),
    ];
    return { now, later: skills.filter((skill) => !now.includes(skill)) };
  }
  let left = carriedChars;
  const now = skills.filter((skill) => {
    left -= skillText(skill)!.text.length;
    return left >= 0;
  });
  return { now, later: skills.filter((skill) => !now.includes(skill)) };
}

const list = (items: readonly string[]) => items.join("、");

/** 定位的三行：Supervisor 只看这个决定交不交给它，它自己也按这个分清哪些归它。 */
export const positionText = (
  { duty, takes, leaves }: Bot,
  indent = "",
): string =>
  [
    duty && `${indent}职责：${duty}`,
    takes.length ? `${indent}接收：${list(takes)}` : "",
    leaves.length ? `${indent}不接收：${list(leaves)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

const rosterText = (roster: readonly Bot[]) =>
  [
    "你手下的 Bot，各自固定负责一类工作：",
    ...roster.map((bot) =>
      [
        `- ${bot.name}${bot.isTrial ? "（实习）" : ""}`,
        positionText(bot, "  "),
        ...(bot.weak ?? []).map((item) => `  待改进：${weakText(item)}`),
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n");

/** 亲自动手的规矩；能不能亲自写文件、运行命令按它的配置。 */
const ownHandsText = (bot: Bot) =>
  [
    "你亲自动手之前：",
    hasTool(bot, "files")
      ? `- 你可以亲自写文件，只写交付物，放在${bot.folder ? `「${bot.folder}」里` : "当前工作目录里"}。项目里的代码和文件不自己改。`
      : "- 不亲自写文件。",
    hasTool(bot, "commands")
      ? "- 你可以亲自运行命令：跑测试和检查，以及只看不改的命令，直接做。"
      : "- 命令只运行只看不改的（例如 git status、git log），直接做。",
    "- 列文件、找内容、看文件用读取和查找的工具，不用命令：运行命令可能要用户逐条允许，他不在就卡住了。",
    "- 其他会改变东西的操作（装依赖、提交或推送、对外发送、删东西），先用 ledger_list 看允许过没有：允许过的，先用 ledger_record 登记、填上许可 ID 再做，做完补上结果；没有的，用 ledger_request_permission 申请，然后停下等回复。用户在这段对话里点名让你做某个操作也算允许，登记时把原话抄进 userSaid。",
    "- 许可只管写明的那件事和那个项目；用户拒绝过的不换个说法再申请。Agent 设置里放行了工具，不等于用户允许了这件事。",
  ].join("\n");

/** 用户给 Supervisor 改过名字或定位的，告诉它；没改过就不提。 */
const titleText = ({ name, duty }: Bot) =>
  [
    name === mainName ? "" : `用户叫你「${name}」，这就是你的名字。`,
    duty && duty !== mainDuty ? `用户对你的定位：${duty}` : "",
  ]
    .filter(Boolean)
    .join("\n");

const identityText = (bot: Bot) =>
  `你是用户的 Bot「${bot.name}」，在 Supervisor 手下做事。你的定位：\n${positionText(bot) || "职责：还没写"}`;

const rulesText = (own: readonly BotRule[], common: readonly BotRule[]) => {
  const rules = [...own, ...common].map(({ text }) => text.trim());
  return rules.length
    ? `用户自己的准则，和上面的默认做法不一致时按这里的（底线除外）。开头写着是哪类事的，只用在那类事上：\n${rules.join("\n")}`
    : "";
};

const sourcesText = ({ sources }: Bot) =>
  sources.length
    ? `动手前先看这些资料：\n${sources.map((path) => `- ${path}`).join("\n")}`
    : "";

export function assemble(context: PromptContext): {
  readonly text: string;
  readonly version: string;
} {
  const { bot, common, roster } = context;
  const isMain = bot.id === mainBot;
  const { now, later } = splitSkills(context);
  const skills = now.map((skill) => skillText(skill)!.text);
  const hasLead = now.some(({ id }) => leadSkills.includes(id));
  const text = [
    ...(isMain
      ? [
          fixedContent.persona,
          titleText(bot),
          ...skills,
          ...(roster.length && context.kind !== "run"
            ? [
                hasLead
                  ? rosterText(roster)
                  : `${rosterText(roster)}\n用户点名交给谁的才交给它，在 works 那一项写 bot。`,
              ]
            : []),
          fixedContent.handsOn,
        ]
      : [
          identityText(bot),
          fixedContent.bot,
          bot.isTrial ? fixedContent.botTrial : "",
          hasTool(bot, "works") ? fixedContent.botWorks : fixedContent.botOwn,
          ...skills,
          ownHandsText(bot),
        ]),
    context.kind === "run" ? "" : paceText(context.pace),
    sourcesText(bot),
    rulesText(bot.rules, common),
    later.length
      ? `还有几份做事方法，用到时先用 guide_read 读：\n${later
          .map((skill) => {
            const { name, use } = skillText(skill)!;
            return `- ${skill.id}（${name}）：${use}`;
          })
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { text, version: digest(text) };
}

/** 读一份没有常驻的技能。 */
export function readGuide(
  id: string,
  context: Pick<PromptContext, "bot" | "roster">,
): string {
  const skills = usable(context);
  const found = skills.find((skill) => skill.id === id);
  if (!found)
    throw new Error(
      `没有这份说明：${id}。可以读的：${skills.map((skill) => skill.id).join("、")}`,
    );
  return skillText(found)!.text;
}

/** 带给它开的会话的规则：用户对它提的要求，做事的会话也要守。 */
export const rulesForWork = (
  bot: Pick<Bot, "rules">,
  common: readonly BotRule[],
): readonly string[] =>
  [...bot.rules, ...common].map(({ text }) => text.trim()).filter(Boolean);
