/** 把事项写成给 Supervisor 和 Bot 看的文字：现在是什么情况、定了什么、哪些还没有证据。 */
import { calledBots, type Bot } from "../bots/model.ts";
import {
  evidenceLabels,
  howText,
  isProven,
  metCount,
  statusText,
  unowned,
  waitingLabel,
  workStatusLabels,
  type Criterion,
  type Evidence,
  type Matter,
  type Waiting,
  type Work,
} from "./model.ts";

const clock = (at: number) =>
  new Date(at).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
/** 给用户看的说法是「你」，给它看时换成「用户」。 */
const toSupervisor = (text: string) => text.replaceAll("你", "用户");

/** 负责这件事的那个：自己看自己的是「你」，Supervisor 看 Bot 的写它的名字。 */
const actorOf = (by: Matter["trace"][number]["by"], self: string) =>
  ({ user: "用户", supervisor: self, session: "会话", system: "" })[by];

const stateLabels = {
  open: "还没核对",
  met: "做到了",
  unmet: "没做到",
} as const;

const evidenceText = ({ kind, from, by, at }: Evidence) =>
  `（${by ? `「${by}」核对的，` : ""}${toSupervisor(evidenceLabels[kind])}，${from}，${clock(at)}）`;
const criterionLine = (item: Criterion, isLoose: boolean) =>
  `- [${item.id}] ${item.text}｜${stateLabels[item.state]}${isLoose ? "，还没有会话负责" : ""}${item.note ? `：${item.note}` : ""}${item.evidence ? evidenceText(item.evidence) : ""}`;

/** 交给 Bot 的那一份停下来，等的是谁。 */
const workStatusOf = ({ status, bot }: Work) =>
  bot && status === "idle"
    ? "停下了，等你看"
    : toSupervisor(workStatusLabels[status]);

export function describeWork(work: Work, isBrief = false): string {
  return [
    `- [${work.id}] ${work.title}｜${workStatusOf(work)}｜${howText(work)}${work.project ? `｜${work.project}` : ""}${work.isCritique ? "｜交付前来挑错的，不负责做" : work.isReadOnly ? "｜只查看" : ""}${work.rework ? `｜打回过 ${work.rework.count} 次` : ""}${work.criteria?.length ? `｜负责 ${work.criteria.join("、")}` : ""}${work.after.length ? `｜等 ${work.after.join("、")} 做完` : ""}`,
    ...(work.session ? [`  会话 ID：${work.session.sessionId}`] : []),
    ...(work.note ? [`  情况：${work.note}`] : []),
    ...(work.outbox
      ? [
          `  要说的话还没发出（${work.outbox.reason === "busy" ? "会话还在回复" : "用户正看着这个会话"}）：${work.outbox.text}`,
        ]
      : []),
    ...(work.pushes ? [`  已经连续推进 ${work.pushes} 次`] : []),
    ...(!isBrief && work.status === "planned"
      ? [`  要做的：${work.task}`]
      : []),
  ].join("\n");
}

const listed = (items: Waiting["deliverables"]) =>
  (items ?? [])
    .map(({ target, detail }) => `- ${target}：${detail}`)
    .join("\n");

/** Bot 交回的：做成了什么、每条凭什么、要留意什么、接着还要谁做什么。编号用原来那件事的。 */
export function describeHandover(child: Matter): string {
  const { waiting } = child;
  const missing = child.criteria.filter((item) => !isProven(item));
  return [
    waiting?.result ?? waiting?.text ?? child.result,
    waiting?.deliverables?.length &&
      `改动与交付：\n${listed(waiting.deliverables)}`,
    waiting?.attention && `要留意：${waiting.attention}`,
    waiting?.isAccepted && "用户在它那边已经看过、通过了。",
    child.criteria.length &&
      `逐条核对：\n${child.criteria.map((item) => criterionLine({ ...item, id: item.of ?? item.id }, false)).join("\n")}`,
    missing.length &&
      `有 ${missing.length} 条没做到，先别收下：${missing.map((item) => item.of ?? item.id).join("、")}。`,
    waiting?.next && `建议下一步：${waiting.next}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** 用户交代、点头或改要求的时候点过名、要它接着做的 Bot。 */
export const calledIn = (
  { origin, approved, changes }: Matter,
  bots: readonly Bot[],
): readonly Bot[] =>
  calledBots(
    [
      origin.text,
      approved?.basis ?? "",
      ...changes.map(({ basis }) => basis),
    ].join("\n"),
    bots,
  );

/** Bot 做完了用户直接交代它的一件，后面还要别人做：叫 Supervisor 来安排。called 是用户点过名的。 */
export const describeFollowUp = (
  { id, title, result, origin }: Matter,
  name: string,
  next: string,
  called: readonly string[],
): string =>
  [
    "这次是程序叫你来看的，用户不一定在。",
    `「${name}」做完了用户直接交代它的一件事 [${id}] ${title}：\n${result}`,
    `用户当时说的：\n> ${origin.text.replace(/\n/g, "\n> ")}`,
    `它说后面还要：${next}`,
    [
      "后面怎么安排由你定：",
      `- 先安排用户说过做完要接着做的${called.length ? `（他点了名：${called.join("、")}）` : ""}：用 matter_open 记成一件事，follows 写 ${id}，只记他说过的这几步，works 里交给合适的 Bot，没有合适的就直接开会话。记下后接着用 matter_start，userSaid 照抄他说这一步的那句，不用再问他。`,
      "- 他没说过、你觉得值得做的：另外记成一件事，问他要不要开始。",
      "- 推送、删除这类，只是文件里或会话里提到、他没说过的：不记，告诉他一声就行。",
      "- 不用做的，不安排。",
      "最后用一两句话告诉用户后面怎么安排的。",
    ].join("\n"),
  ].join("\n\n");

/** 它在问的那句，连同给出的几个选法。 */
export const describeQuestion = ({
  text,
  options,
}: Pick<Waiting, "text" | "options">): string =>
  [
    text,
    ...(options ?? []).map(
      ({ label, detail, recommended }) =>
        `- ${label}${recommended ? "（它建议这个）" : ""}：${detail}`,
    ),
  ].join("\n");

const waitingLine = (waiting: Waiting) =>
  waiting.kind === "handed"
    ? `已经交回，等 Supervisor 核对：${waiting.text}`
    : waiting.kind === "upward"
      ? `问了 Supervisor，在等它答复：${waiting.text}`
      : `在等用户（${toSupervisor(waitingLabel(waiting.kind))}）：${waiting.text}`;

/** self 是负责这件事的那个怎么称呼；hasSessions 为 false 时它不开会话，不提执行会话。 */
export function describeMatter(
  matter: Matter,
  {
    self = "你",
    hasSessions = true,
  }: { readonly self?: string; readonly hasSessions?: boolean } = {},
): string {
  const recent = matter.trace.slice(-8);
  const loose = matter.approved && hasSessions ? unowned(matter) : [];
  return [
    `事项 [${matter.id}] ${matter.title}｜${toSupervisor(statusText(matter))}`,
    ...(self === "你" ? [] : [`归 ${self} 管`]),
    ...(matter.parent ? [`Supervisor 交代的：${matter.origin.text}`] : []),
    `目标：${matter.goal || "（还没谈清）"}`,
    ...(matter.risk
      ? [
          `出了错很难收回，交付前要另外挑错${matter.isDirect ? "；用户说直接交，不挑了" : ""}`,
        ]
      : []),
    matter.criteria.length
      ? `完成标准（做到 ${metCount(matter)}/${matter.criteria.length}）：\n${matter.criteria.map((item) => criterionLine(item, loose.includes(item))).join("\n")}`
      : "完成标准：（还没谈清）",
    ...(matter.decisions.length
      ? [
          `已经定下的：\n${matter.decisions.map(({ text, basis }) => `- ${text}（${basis}）`).join("\n")}`,
        ]
      : []),
    ...(matter.sources.length
      ? [
          `依据的会话：\n${matter.sources.map(({ session, said }) => `- [${session.sessionId}]「${session.title}」：${said}`).join("\n")}`,
        ]
      : []),
    ...(matter.unsure.length
      ? [`还拿不准：\n${matter.unsure.map((item) => `- ${item}`).join("\n")}`]
      : []),
    ...(matter.works.length
      ? [
          `执行会话：\n${matter.works.map((work) => describeWork(work)).join("\n")}`,
        ]
      : hasSessions
        ? ["执行会话：还没有安排"]
        : []),
    ...(matter.waiting ? [waitingLine(matter.waiting)] : []),
    matter.approved
      ? `用户已经同意开始：${matter.approved.basis}`
      : "用户还没有同意开始",
    ...(matter.result ? [`结果：${matter.result}`] : []),
    ...(recent.length
      ? [
          `最近的经过：\n${recent.map(({ at, by, text }) => `- ${clock(at)} ${actorOf(by, self)}${text}`).join("\n")}`,
        ]
      : []),
  ].join("\n");
}

/** 别的对话里、执行会话里、界面上发生的变化，说给没在场的对话听。 */
export function describeNews(
  matters: readonly Matter[],
  since: number | undefined,
): string {
  if (!matters.length) return "";
  const lines = matters.map((matter) => {
    const recent = matter.trace.filter(({ at }) => at > (since ?? 0)).slice(-8);
    return [
      `- [${matter.id}] ${matter.title}｜${toSupervisor(statusText(matter))}${matter.criteria.length ? `｜标准做到 ${metCount(matter)}/${matter.criteria.length}` : ""}`,
      `  目标：${matter.goal || "（还没谈清）"}`,
      ...(matter.outcome && matter.result ? [`  结果：${matter.result}`] : []),
      ...recent.map(
        ({ at, by, text }) => `  ${clock(at)} ${actorOf(by, "你")}${text}`,
      ),
    ].join("\n");
  });
  return [
    since === undefined
      ? "现在的事项："
      : "你上次在这里说话之后，事项有了这些变化（在别处发生的，用户不一定跟你提过）：",
    ...lines,
    "说到这些事时以这里为准，前面说过的可能已经过时；要细节用 matter_get 看。和用户这句话无关的不用提。",
  ].join("\n");
}

/** 在等他验收的，他一开口就带上：只说收尾了、没有真的结束，那件事会一直挂在汇报箱里。 */
export const describeReview = ({ title }: Matter): string =>
  `「${title}」在等用户验收，还没有结束。他说没问题、可以收尾了，就是通过：当场用 matter_end 结束，userSaid 照抄他那句。他要改的，安排人改；只是问，就答他。`;

/** 首页上正摆着的那句是 Bot 问的：Supervisor 不替它做主，照原话转过去。 */
export const describeBotAsk = (
  matter: Matter,
  ask: string,
  name: string,
): string =>
  [
    `首页上正在替「${name}」问用户这件事，他这句多半是在回它：\n[${matter.id}] ${ask}`,
    `- 他同意了、说了该怎样、不要了，或晚点再说：都用 work_say 转告「${name}」，matterId 写上面这个，userSaid 照抄他这句，text 写清他定了什么。`,
    "- 他说的是别的：照常回他，不用提这件。",
    "回他一两句就停，不要接着问下一件，首页会接着问。",
  ].join("\n");

/** 首页上正摆着的那句：他在主对话里说的话，多半是在回它。 */
export const describeAsk = (
  matter: Matter,
  ask: string,
  hasSessions = true,
): string =>
  [
    `首页上正在问用户这件事，他这句多半是在回它：\n[${matter.id}] ${ask}`,
    `- 他同意了，或说了该怎样：照他说的办。${hasSessions ? "会话要接着做的，用 work_say 告诉它；" : ""}结果看过了的，用 matter_end；同意开始的，用 matter_start；都在 userSaid 照抄他这句，${hasSessions ? "matterId 或 " : ""}id 写上面这个。`,
    hasSessions
      ? "- 他说不对，也说了该怎样：先让做错的停下（work_stop），要求变了用 matter_update 改，再让会话照新的做。"
      : "- 他说不对，也说了该怎样：要求变了用 matter_update 改，再照新的做。",
    "- 他只说不对，没说哪儿不对：先什么都不动，问他哪儿不对。",
    "- 他说晚点再说，或他自己去办：用 matter_update 的 isLater 先放着。",
    "- 他说的是别的：照常回他，不用提这件。",
    "回他一两句就停，不要接着问下一件，首页会接着问。",
  ].join("\n");

/** 列表里的一条；归别的 Bot 管的写上名字。 */
export const matterLine = (matter: Matter, owner = ""): string =>
  [
    `- [${matter.id}] ${matter.title}｜${owner ? `归「${owner}」管｜` : ""}${toSupervisor(statusText(matter))}${matter.criteria.length ? `｜标准做到 ${metCount(matter)}/${matter.criteria.length}` : ""}｜${clock(matter.updatedAt)}`,
    ...(matter.waiting ? [`  ${matter.waiting.text}`] : []),
    ...(matter.outcome && matter.result ? [`  结果：${matter.result}`] : []),
    ...(matter.outcome
      ? []
      : matter.works.map((work) => `  ${describeWork(work, true)}`)),
  ].join("\n");
