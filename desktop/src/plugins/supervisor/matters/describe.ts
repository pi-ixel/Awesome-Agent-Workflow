/** 把事项写成给 Supervisor 看的文字：现在是什么情况、定了什么、哪些还没有证据。 */
import {
  evidenceLabels,
  howText,
  metCount,
  statusText,
  unowned,
  waitingLabel,
  workStatusLabels,
  type Criterion,
  type Matter,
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

const traceNames = {
  user: "用户",
  supervisor: "你",
  session: "会话",
  system: "",
} as const;

const stateLabels = {
  open: "还没核对",
  met: "做到了",
  unmet: "没做到",
} as const;

const criterionLine = (item: Criterion, isLoose: boolean) =>
  `- [${item.id}] ${item.text}｜${stateLabels[item.state]}${isLoose ? "，还没有会话负责" : ""}${item.note ? `：${item.note}` : ""}${
    item.evidence
      ? `（${toSupervisor(evidenceLabels[item.evidence.kind])}，${item.evidence.from}，${clock(item.evidence.at)}）`
      : ""
  }`;

export function describeWork(work: Work, isBrief = false): string {
  return [
    `- [${work.id}] ${work.title}｜${toSupervisor(workStatusLabels[work.status])}｜${howText(work)}｜${work.project}${work.isReadOnly ? "｜只查看" : ""}${work.criteria?.length ? `｜负责 ${work.criteria.join("、")}` : ""}${work.after.length ? `｜等 ${work.after.join("、")} 做完` : ""}`,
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

export function describeMatter(matter: Matter): string {
  const recent = matter.trace.slice(-8);
  const loose = matter.approved ? unowned(matter) : [];
  return [
    `事项 [${matter.id}] ${matter.title}｜${toSupervisor(statusText(matter))}`,
    `目标：${matter.goal || "（还没谈清）"}`,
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
    matter.works.length
      ? `执行会话：\n${matter.works.map((work) => describeWork(work)).join("\n")}`
      : "执行会话：还没有安排",
    ...(matter.waiting
      ? [
          `在等用户（${toSupervisor(waitingLabel(matter.waiting.kind))}）：${matter.waiting.text}`,
        ]
      : []),
    matter.approved
      ? `用户已经同意开始：${matter.approved.basis}`
      : "用户还没有同意开始",
    ...(matter.result ? [`结果：${matter.result}`] : []),
    ...(recent.length
      ? [
          `最近的经过：\n${recent.map(({ at, by, text }) => `- ${clock(at)} ${traceNames[by]}${text}`).join("\n")}`,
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
        ({ at, by, text }) => `  ${clock(at)} ${traceNames[by]}${text}`,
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

/** 首页上正摆着的那句：他在主对话里说的话，多半是在回它。 */
export const describeAsk = (matter: Matter, ask: string): string =>
  [
    `首页上正在问用户这件事，他这句多半是在回它：\n[${matter.id}] ${ask}`,
    "- 他同意了，或说了该怎样：照他说的办。会话要接着做的，用 work_say 告诉它；结果看过了的，用 matter_end；同意开始的，用 matter_start；都在 userSaid 照抄他这句，matterId 或 id 写上面这个。",
    "- 他说不对，也说了该怎样：先让做错的停下（work_stop），要求变了用 matter_update 改，再让会话照新的做。",
    "- 他只说不对，没说哪儿不对：先什么都不动，问他哪儿不对。",
    "- 他说晚点再说，或他自己去办：用 matter_update 的 isLater 先放着。",
    "- 他说的是别的：照常回他，不用提这件。",
    "回他一两句就停，不要接着问下一件，首页会接着问。",
  ].join("\n");

/** 列表里的一条。 */
export const matterLine = (matter: Matter): string =>
  [
    `- [${matter.id}] ${matter.title}｜${toSupervisor(statusText(matter))}${matter.criteria.length ? `｜标准做到 ${metCount(matter)}/${matter.criteria.length}` : ""}｜${clock(matter.updatedAt)}`,
    ...(matter.waiting ? [`  ${matter.waiting.text}`] : []),
    ...(matter.outcome && matter.result ? [`  结果：${matter.result}`] : []),
    ...(matter.outcome
      ? []
      : matter.works.map((work) => `  ${describeWork(work, true)}`)),
  ].join("\n");
