/** 发给执行会话的话：能看到的部分是要做的事，说明收起来。发出的都标明来自 Supervisor。 */
import {
  pluginMessage,
  type MessageDisplay,
} from "../../../shared/messageDisplay.ts";
import {
  ownersOf,
  type Matter,
  type Reference,
  type Work,
} from "../matters/model.ts";
import { critiqueGuide, tryRules } from "./critique.ts";

/** 应用替 Supervisor 和 Bot 发的话都用这个来源，不算用户说的。 */
export const supervisorSource = "supervisor";

/** 是谁在对会话说话，和用户对它提的、会话也要守的规则。 */
export interface Voice {
  readonly speaker: string;
  readonly rules: readonly string[];
}
const ruleText = ({ rules }: Voice) =>
  rules.length
    ? `用户一贯的要求，这件事里用得上的照做：\n${rules.map((rule) => `- ${rule}`).join("\n")}`
    : "";

export interface Outgoing {
  readonly text: string;
  readonly display: MessageDisplay;
}

/** 用户看到「Supervisor 说」或「开发 说」，Agent 看到完整内容。 */
const message = (visible: string, folded: string, foldLabel: string) =>
  pluginMessage({ source: supervisorSource, visible, folded, foldLabel });

const reportGuide = [
  "怎么配合：",
  "- 先看代码和 git 的现状再动手，和上面说的对不上时，以现状为准并说出来。",
  "- 命名、写法、实现方式自己定。会影响结果的取舍、需要的信息在项目里找不到时，把问题和选项说清楚，停下等回复，不要去项目外面翻找。",
  "- 不提交、不推送、不改这件事之外的东西，除非上面写明了要做。",
  "- 做完或做不下去时，最后一条回复先用一句话说结果，再对照完成标准逐条写：做到没有，用什么命令或操作验证的，关键输出是什么。没验证的明说没验证，没做的明说没做。",
  "- 改了别人会用到的接口（参数、返回、文件格式），在回复里单独写明改成什么样，调用方和文档改了没有；不归你改的也说出来。",
  "- 用户可能直接在这个会话里和你说话，用户说的优先；和上面不一致时按用户的做，并在回复里说明改了什么。",
].join("\n");

const referencesText = (references: readonly Reference[]) =>
  references.length
    ? [
        "从别的会话问来的背景，说的是当时的情况，用之前先核对：",
        ...references.map(
          ({ session, question, answer }) =>
            `- 会话「${session.title}」：${question}\n  ${answer.replace(/\n/g, "\n  ")}`,
        ),
      ].join("\n")
    : "";

const startGuide = (work: Work) =>
  work.how === "fork"
    ? `你是从会话「${work.from?.title ?? ""}」分出来的，带着它到那时为止的内容。原会话保持原样，它没做完的事不归你。下面是一件新的事。`
    : work.how === "continue"
      ? "下面是接着交给你的一件事，沿用你在这个会话里已经了解的背景；和之前的要求不一致时，以这次的为准。"
      : "";

const othersText = (matter: Matter, work: Work) => {
  const others = matter.works.filter(
    ({ id, status, isReplaced }) =>
      id !== work.id && status !== "stopped" && !isReplaced,
  );
  return others.length
    ? [
        "同一件事里别人负责的部分，不用你做：",
        ...others.map(
          (other) =>
            `- ${other.title}${other.bot ? `（交给「${other.bot.name}」）` : `（${other.project}）`}${other.status === "closed" && other.note ? `：已做完，${other.note}` : ""}`,
        ),
      ].join("\n")
    : "";
};

/** 归它负责的单独列出来，免得几个会话都以为是别人的。 */
function criteriaText(matter: Matter, work: Work): string {
  const list = (items: Matter["criteria"]) =>
    items.map(({ text }) => `- ${text}`).join("\n");
  const isOwn = ({ id }: { readonly id: string }) =>
    ownersOf(matter, id).some((owner) => owner.id === work.id);
  const own = matter.criteria.filter(isOwn);
  const rest = matter.criteria.filter((item) => !isOwn(item));
  return !matter.criteria.length
    ? ""
    : own.length
      ? [
          `完成标准，用户确认过，这几条由你负责：\n${list(own)}`,
          ...(rest.length ? [`别的几条由别的会话负责：\n${list(rest)}`] : []),
        ].join("\n")
      : `完成标准（用户确认过；你负责和这一项有关的）：\n${list(matter.criteria)}`;
}

/** 第一次交代：这一项要做什么，加上整件事的目标、标准和已定的决定。 */
export function briefMessage(
  matter: Matter,
  work: Work,
  voice: Voice,
  changes = "",
): Outgoing {
  const criteria = criteriaText(matter, work);
  return message(
    work.task,
    [
      startGuide(work),
      `整件事：${matter.title}\n目标：${matter.goal}`,
      criteria,
      matter.decisions.length
        ? `已经定下的：\n${matter.decisions.map(({ text }) => `- ${text}`).join("\n")}`
        : "",
      othersText(matter, work),
      changes && `你上次停下之后，项目里有这些变化：\n${changes}`,
      referencesText(work.references),
      ruleText(voice),
      work.isReadOnly
        ? "这一项只查看和分析，不要修改任何文件，也不要运行会改变东西的命令。"
        : "",
      tryRules(matter.risk),
      reportGuide,
    ]
      .filter(Boolean)
      .join("\n\n"),
    `${voice.speaker} 交办，附目标和标准`,
  );
}

/** 找来挑错的：不附标准和怎么配合，免得照着清单看。 */
export const critiqueMessage = (work: Work, { speaker }: Voice): Outgoing =>
  message(
    "事情做好了，准备交付。先想清楚哪里会出事、该怎么查，写成一份审视设计，先不动手查。",
    work.task,
    `${speaker} 请你挑错，附背景`,
  );

/** 之后对它说的：也不附标准，附上这一步怎么做。 */
export const critiqueSay = (
  work: Work,
  text: string,
  { speaker }: Voice,
): Outgoing =>
  message(
    text,
    `这条是 ${speaker} 说的，不是用户本人。\n\n${critiqueGuide(work.critiqueStep ?? "look")}`,
    `${speaker} 说，附这一步怎么做`,
  );

/** 工作流收到的内容没有收起的部分，写成一整段。 */
export const workflowBrief = (matter: Matter, work: Work, voice: Voice) =>
  briefMessage(matter, work, voice).text;

/** 交给 Bot 时说的：要做什么、整件事是什么、别的几份归谁。标准和决定在它那边的记录里。 */
export const assignText = (matter: Matter, work: Work): string =>
  [
    `「${work.title}」\n${work.task}`,
    `整件事：${matter.title}\n目标：${matter.goal}`,
    othersText(matter, work),
    referencesText(work.references),
  ]
    .filter(Boolean)
    .join("\n\n");

/** 中途补充、回答提问或让它接着做。 */
export function sayMessage(
  matter: Matter,
  text: string,
  { speaker }: Voice,
): Outgoing {
  return message(
    text,
    [
      `这条是 ${speaker} 说的，不是用户本人。`,
      `整件事现在的完成标准：\n${matter.criteria.map((item) => `- ${item.text}`).join("\n")}`,
      "做完后对照标准说明结果和验证用的命令、关键输出；没验证的明说没验证。",
    ].join("\n\n"),
    `${speaker} 说，附完成标准`,
  );
}
