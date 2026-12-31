/**
 * 唤醒：执行会话有了变化、Bot 交回了、Supervisor 有话要说，叫负责的那个到事项自己的对话里看一眼。
 *
 * - 同一个事项的变化合成一次看；Supervisor 和每个 Bot 各排各的队，自己那队同时只看一件；
 * - 开始前重读现状，会话又在做了、事项结束了的不再看；
 * - 用户正在这个对话里说话时等他那一轮结束；
 * - 每天有次数上限，各算各的；单次停住了或做得太久就停下，等用户允许的时间不算；用完了或没看完，都去问用户，不悄悄停住。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import { directBasis } from "../agent/matterTools.ts";
import { defaultPace, type Pace } from "../bots/model.ts";
import type { MatterActions } from "../matters/actions.ts";
import {
  describeHandover,
  describeMatter,
  describeQuestion,
} from "../matters/describe.ts";
import {
  hasMovingWork,
  holdsWorkspace,
  isOpen,
  isOwnedBy,
  isPressing,
  isUpward,
  sameProject,
  type Matter,
  type Waiting,
} from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import {
  isLeadThread,
  type EndedTurn,
  type Threads,
  type TurnLimit,
} from "../threads/threads.ts";
import { designNote, tryRules } from "./critique.ts";
import type { WorkEvent } from "./runner.ts";

/** 同时最多看这么多件：都要占 Agent 连接，给用户自己的会话留余量。 */
const maxLooking = 3;
/** 一轮做到多久算太久，按它设的来：Bot 写稿、跑回归都在自己的对话里做，可能很长。 */
const limitOf = ({
  quietMinutes = defaultPace.quietMinutes,
  totalMinutes = defaultPace.totalMinutes,
}: Partial<Pick<Pace, "quietMinutes" | "totalMinutes">>): TurnLimit => ({
  quietMs: quietMinutes * 60_000,
  totalMs: totalMinutes * 60_000,
});

/** 他的话听着是通过了：没有在问，也没有提要求。 */
const soundsAccepted = (said: string) =>
  /没问题|没毛病|通过|收尾|结束|可以|挺好|不错|^好|^行/.test(said) &&
  !/[？?]|不行|不对|不可以|还要|再改|改成|改一下/.test(said);

/** 不是会话的变化，各说各的，不合并。 */
const isNote = ({ kind }: WorkEvent) =>
  kind === "assigned" ||
  kind === "told" ||
  kind === "changed" ||
  kind === "decided";

const quoted = (text: string) => `> ${text.replace(/\n/g, "\n> ")}`;

/** 话里请他定开不开始了；「可以就开始」「说一声」「可以的话我就开始」「说「开始」就动工」也算。 */
const hasAsked = (reply: string) =>
  /[？?]|要不要|可以(就|的话)|没问题(就|的话)|行(的话|就)|点头|说(一?[声句]|「?开始)|等你|你看过|你定|确认(后|了|一下)/.test(
    reply,
  );

function eventText(
  matter: Matter,
  event: WorkEvent,
  childOf: (workId: string) => Matter | undefined,
): string {
  const work = matter.works.find(({ id }) => id === event.workId);
  const title = `「${work?.title ?? event.workId}」（${event.workId}）`;
  const name = work?.bot?.name ?? "Bot";
  const child = childOf(event.workId);
  switch (event.kind) {
    case "assigned":
      if (!matter.parent)
        return `用户同意开始了：${matter.approved?.basis ?? ""}。现在就做，做完逐条核对，再用 matter_end 结束。`;
      return `Supervisor 交给你一份工作：\n${event.text ?? ""}\n\n用户已经同意做整件事，你负责的这一份直接开始，不用再问要不要开始。`;
    case "told":
      return `Supervisor 说：\n${quoted(event.text ?? "")}\n\n和之前的不一致时，以这次的为准。`;
    case "changed":
      return [
        `用户直接跟「${name}」改了要求：\n${event.text ?? ""}`,
        `这件事对应的标准已经跟着改了，「${name}」自己也知道，不用再告诉它。你看别的几份受不受影响：正在做的、已经收下的，只要是按旧的要求做的，都用 work_say 让它跟着改。`,
      ].join("\n\n");
    case "decided":
      return `用户跟「${name}」定了：\n${event.text ?? ""}\n\n已经记进这件事，「${name}」自己也知道，不用再告诉它。别的几份用得上的，用 work_say 告诉它们；用不上就不用做什么。`;
    case "handed":
      return [
        `「${name}」交回了${title}：`,
        child ? describeHandover(child) : (work?.reply ?? ""),
        ...(event.userSaid.length
          ? [
              `用户在它那边说过，照这些做的不用再问他：\n${event.userSaid.map(quoted).join("\n")}`,
            ]
          : []),
        [
          "引文程序都验过，不用从头再查。你看：标准是不是都做到了，有没有漏掉用户在意的，和别的几份对不对得上。",
          "- 没问题：用 work_done 收下，等着它的那几份随即开始。建议里值得做的，用 work_add 安排给合适的人。",
          "- 差在它自己身上：用 work_say 说清差在哪，让它接着做同一份。",
          `- 它查出的是别人那份的问题：这一份先不收下。用 work_say 把现象和复现步骤原样告诉做那份的，让它接着改；改好收下之后，再用 work_say 让「${name}」重新验一遍。`,
        ].join("\n"),
      ].join("\n\n");
    case "asked": {
      // 同一件事别人已经在问用户的，不能由它替用户定了。
      const open = matter.works.flatMap(({ id, bot }) => {
        const waiting = id === event.workId ? undefined : childOf(id)?.waiting;
        return waiting?.kind === "question"
          ? [`「${bot?.name ?? "Bot"}」问：${waiting.text}`]
          : [];
      });
      return [
        `「${name}」在做${title}，它问你：\n${quoted(child?.waiting?.kind === "upward" ? describeQuestion(child.waiting) : (work?.reply ?? ""))}`,
        ...(open.length
          ? [
              `用户那边还挂着这些没答的：\n${open.map(quoted).join("\n")}\n它问的就是其中一件的，等用户定，你不替他定，也不再问一遍：用 work_say 告诉它先做别的，用户答了你会告诉它。`,
            ]
          : []),
        "答案在目标、标准、已定的决定、代码或会话里的，直接用 work_say 回答它。要拿主意的，先看属不属于先问用户的那几类：属于的用 matter_ask 问用户，等他答了再用 work_say 告诉它；不属于的你自己定，写进 ownChoice。",
      ].join("\n\n");
    }
    case "dropped":
      return `「${name}」那边的${title}不做了：${work?.note || "没有说明原因"}\n看这件事还缺什么：还要做的另外安排，不用做了的标准照用户说的去掉。`;
    default:
      break;
  }
  if (work?.isCritique && event.kind === "stopped" && !event.userSaid.length) {
    if (work.critiqueStep === "design") return designNote(matter, work.reply);
    return [
      `负责审查的会话看完了，它说：\n${work.reply || "（没有留下内容）"}`,
      [
        "它没参与做，也没看过完成标准，可能说得对，也可能看错。逐条定，不成立的说得出为什么：",
        "- 做的会话说过的，和它看到的对一遍；对不上的，以实际看到的为准。",
        "- 是真的、由这次带来的：自己先核实，确认之后用 work_say 打回给做的会话，rework 写清差在哪、会造成什么后果。是你自己做的，自己改好。用户没提过，不是不改的理由。",
        "- 要改用户定过的，或明显超出这件事、要不要做得由他定的：用 matter_ask 问，带上后果和你的建议。",
        "- 不成立，或本来就这样、这次没有变坏的：不用改。",
        "都处理完、改过的重新验过，再用 matter_end，handled 写每一条最后怎么样了；它没法验证的，也写进去。",
      ].join("\n"),
    ].join("\n\n");
  }
  const beside = matter.works.filter(
    (other) =>
      other.id !== event.workId &&
      holdsWorkspace(other) &&
      sameProject(other.project, work?.project ?? null),
  );
  return [
    event.kind === "failed"
      ? `${title}出错了：${work?.note || "没有说明原因"}`
      : event.kind === "interrupted"
        ? `应用关过，${title}当时还没做完。先看它做到哪了，再让它接着做。`
        : `${title}停下了。`,
    ...(event.userSaid.length
      ? [
          `用户这期间在这个会话里说了：\n${event.userSaid.map(quoted).join("\n")}\n先分清是改了要求、只是问一句，还是在指点做法。改了要求的，别的会话做的和已经记成做到的标准也要跟着核对。`,
        ]
      : []),
    ...(event.isReviewWithdrawn
      ? [
          "这件事本来在等用户验收，他又在会话里说了话，验收先撤下了。弄清之后重新请他验收，或接着做。",
        ]
      : []),
    ...(beside.length
      ? [
          `同一个项目里「${beside.map(({ title: other }) => other).join("」「")}」也在改，看有没有互相覆盖。`,
        ]
      : []),
    ...(event.dropped
      ? [
          `你原来想对它说、还没发出的话已经作废，需要的话重新说：${event.dropped}`,
        ]
      : []),
    ...(work?.reply ? [`它最后说：\n${work.reply}`] : []),
  ].join("\n\n");
}

/**
 * 核对时不拿真的试。写在每次来核对的这一刻：只写在工作方法里，它多半会去真的那份上再跑一遍。
 */
function tryNote(matter: Matter, events: readonly WorkEvent[]): string {
  const rules = tryRules(matter.risk);
  if (
    !rules ||
    !events.some(({ kind }) => kind === "stopped" || kind === "handed")
  )
    return "";
  return `${rules}\n真的跑过没有、结果怎样，用 work_evidence 看会话跑过的输出，再看现在的文件，不自己再跑一遍。用户没同意真做之前，也不让会话做。`;
}

export function wakeNote(
  matter: Matter,
  events: readonly WorkEvent[],
  /** 哪些事要先问用户。 */
  asks: string,
  childOf: (workId: string) => Matter | undefined = () => undefined,
  /** 它能不能开会话。 */
  hasSessions = true,
): string {
  const isBot = matter.owner !== undefined;
  return [
    events.some(({ kind }) => kind === "assigned")
      ? ""
      : "这次是程序叫你来看的，用户不一定在。",
    ...(events.length
      ? []
      : [
          "应用关过，你上次可能没看完。没有返回结果的那一步不算做过，现在工具可以正常用了：该核对的重新核对、该说的重新说，不用跟用户解释重启的事。",
        ]),
    ...events.map((event) => eventText(matter, event, childOf)),
    tryNote(matter, events),
    ...(matter.waiting?.kind === "question" || matter.waiting?.kind === "review"
      ? [
          "你之前问用户的，他还没有答。已经不用他定了的，用 matter_update 的 isSettled 撤下；情况变了的，用 matter_ask 重新问。",
        ]
      : []),
    `现在的记录：\n${describeMatter(matter, { hasSessions })}`,
    asks,
    isBot
      ? "看清楚之后落到一处：接着做、用 matter_ask 问，或用 matter_end 交回。最后用一句话说现在怎么样。"
      : "看清楚之后落到一处：让会话接着做、问用户，或结束。刚用 matter_ask 问了他的，最后就把那句话再说一遍；没问他的，用一两句话让他知道现在怎么样：还不能交的，说发现了什么、为什么不能交、接下来怎么做。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const clip = (text: string, limit: number) => {
  const line = text.trim().replace(/\s*\n\s*/g, " ");
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
};

/** 用户在对话里看到的那一行。 */
export function wakeLine(matter: Matter, events: readonly WorkEvent[]): string {
  if (!events.length) return "应用重新打开了，接着看这件事";
  const workOf = ({ workId }: WorkEvent) =>
    matter.works.find(({ id }) => id === workId);
  const lines = events.flatMap((event) => {
    const work = workOf(event);
    const name = work?.bot?.name ?? "Bot";
    switch (event.kind) {
      case "assigned":
        return [
          `${matter.parent ? "Supervisor 交来" : "开始做"}：${matter.title}`,
        ];
      case "told":
        return [`Supervisor 说：${clip(event.text ?? "", 80)}`];
      case "changed":
        return [`你跟「${name}」改了要求，看看别的几份`];
      case "decided":
        return [`你跟「${name}」定了一件事，看看别的几份`];
      case "handed":
        return [`「${name}」交回了「${work?.title ?? ""}」，来核对`];
      case "asked":
        return [`「${name}」来问：${clip(work?.reply ?? "", 60)}`];
      case "dropped":
        return [`「${name}」那边的「${work?.title ?? ""}」不做了`];
      default:
        return [];
    }
  });
  const sessions = events.filter(
    ({ kind }) =>
      kind === "stopped" || kind === "failed" || kind === "interrupted",
  );
  if (!sessions.length) return lines.join("；");
  const names = [
    ...new Set(
      sessions.map((event) => `「${workOf(event)?.title ?? event.workId}」`),
    ),
  ].join("、");
  return [
    ...lines,
    sessions.some(({ kind }) => kind === "failed")
      ? `${names}出错了，来看一下`
      : sessions.some(({ kind }) => kind === "interrupted")
        ? `应用重新打开了，${names}还没做完`
        : sessions.some(({ userSaid }) => userSaid.length)
          ? `${names}停下了，你在里面说过话`
          : `${names}停下了，来核对`,
  ].join("；");
}

/** 今天看了几次；Bot 的各记各的。 */
export interface WakeUsage {
  readonly day: string;
  readonly used: number;
  readonly bots?: Readonly<Record<string, number>>;
}
const dayOf = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
};

/** 归谁管，由谁来看；没写的是 Supervisor。 */
const main = "main";
const ownerOf = (matter: Matter | undefined) => matter?.owner ?? main;

export function createWaker(deps: {
  readonly matters: MatterStore;
  readonly actions: Pick<MatterActions, "approve" | "wait" | "askAgain">;
  readonly threads: Pick<Threads, "ask" | "ensure" | "isRunning" | "store">;
  /** 各自的自动推进和次数上限。 */
  readonly settings: (owner: string) => {
    readonly isAuto: boolean;
    readonly dailyLimit: number;
  } & Partial<Pick<Pace, "quietMinutes" | "totalMinutes">>;
  /** 用户设了直接开始：他让做的记下来就开始，不等他点头。 */
  readonly startsDirectly?: () => boolean;
  /** 哪些事要先问用户，写给它看的。 */
  readonly asks: (owner: string) => string;
  readonly nameOf?: (owner: string) => string;
  /** 能不能开会话。 */
  readonly hasSessions?: (owner: string) => boolean;
  readonly readUsage: () => WakeUsage | null;
  readonly writeUsage: (usage: WakeUsage) => void;
  /** 要用户处理：提醒他。 */
  readonly onNeedsUser: (matter: Matter) => void;
  readonly isExiting?: () => boolean;
}) {
  const { matters, actions, threads } = deps;
  const store = createStore<{
    /** 正在看的事项。 */
    readonly looking: readonly string[];
    readonly pending: readonly string[];
  }>(() => ({ looking: [], pending: [] }));
  const waiting = new Map<string, WorkEvent[]>();
  /** 正在看着的事项，各是谁在看。 */
  const busy = new Map<string, string>();
  /** 各件事连着出错了几次。 */
  const failures = new Map<string, number>();
  let disposed = false;

  const today = (): WakeUsage => {
    const day = dayOf(matters.now());
    const usage = deps.readUsage();
    return usage?.day === day ? usage : { day, used: 0 };
  };
  const usedToday = (owner = main) => {
    const usage = today();
    return owner === main ? usage.used : (usage.bots?.[owner] ?? 0);
  };
  const countOne = (owner: string) => {
    const usage = today();
    deps.writeUsage(
      owner === main
        ? { ...usage, used: usage.used + 1 }
        : {
            ...usage,
            bots: { ...usage.bots, [owner]: usedToday(owner) + 1 },
          },
    );
  };
  const showPending = () => store.setState({ pending: [...waiting.keys()] });

  function wake(matterId: string, event?: WorkEvent) {
    if (disposed || deps.isExiting?.()) return;
    const events = waiting.get(matterId) ?? [];
    waiting.delete(matterId);
    // 同一个会话的几次变化，用户说过的话都留着，情况以最后一次为准。
    const same =
      event && !isNote(event)
        ? events.find((item) => !isNote(item) && item.workId === event.workId)
        : undefined;
    waiting.set(matterId, [
      ...events.filter((item) => item !== same),
      ...(event
        ? [
            {
              ...event,
              userSaid: [...(same?.userSaid ?? []), ...event.userSaid],
              ...((event.dropped ?? same?.dropped)
                ? { dropped: event.dropped ?? same?.dropped }
                : {}),
              ...((event.isReviewWithdrawn ?? same?.isReviewWithdrawn)
                ? { isReviewWithdrawn: true as const }
                : {}),
            },
          ]
        : []),
    ]);
    showPending();
    pump();
  }

  /** 排着还没看的不用看了。 */
  function forget(matterId: string) {
    if (waiting.delete(matterId)) showPending();
  }

  async function handOver(
    matterId: string,
    text: string,
    kind: "failed" | "limit",
  ) {
    const matter = matters.get(matterId);
    await actions.wait(
      matterId,
      matter && kind === "failed" ? failedAt(matter, text) : { kind, text },
    );
    const latest = matters.get(matterId);
    if (latest?.waiting && !isUpward(latest.waiting.kind))
      deps.onNeedsUser(latest);
  }

  /**
   * 出错了停在谁那里。Supervisor 交给 Bot 的先告诉 Supervisor，多半说一声就能接着做；
   * 接着做又出错，再说也没有用，直接找用户。
   */
  function failedAt(matter: Matter, text: string): Omit<Waiting, "at"> {
    const count = (failures.get(matter.id) ?? 0) + 1;
    failures.set(matter.id, count);
    return matter.parent && count === 1
      ? { kind: "upward", text: `${text.replace(/。$/, "")}。接着做吗？` }
      : { kind: "failed", text };
  }

  function pump(): void {
    for (;;) {
      // 停在等用户允许的地方的不占位置：他可能离开好久，别的照常看。
      const { asking } = threads.store.getState();
      const active = [...busy]
        .filter(([id]) => !asking.includes(id))
        .map(([, owner]) => owner);
      if (disposed || deps.isExiting?.() || active.length >= maxLooking) return;
      // 用户正在哪个对话里说话、谁手上正看着一件，就先看别的；都在忙就等下一次。
      const next = [...waiting.keys()].find(
        (id) =>
          !threads.isRunning(id) &&
          !busy.has(id) &&
          !active.includes(ownerOf(matters.get(id))),
      );
      if (next === undefined) return;
      const events = waiting.get(next) ?? [];
      waiting.delete(next);
      showPending();
      busy.set(next, ownerOf(matters.get(next)));
      store.setState(({ looking }) => ({ looking: [...looking, next] }));
      void look(next, events)
        .catch(() => {})
        .finally(() => {
          busy.delete(next);
          store.setState(({ looking }) => ({
            looking: looking.filter((id) => id !== next),
          }));
          pump();
        });
    }
  }

  /** 这条变化现在还要不要看。 */
  function isCurrent(matter: Matter, event: WorkEvent): boolean {
    if (isNote(event)) return true;
    const status = matter.works.find(({ id }) => id === event.workId)?.status;
    if (event.kind === "dropped") return status === "stopped";
    return status !== "running" && status !== "closed" && status !== "stopped";
  }

  async function look(matterId: string, events: readonly WorkEvent[]) {
    await matters.settled();
    const matter = matters.get(matterId);
    if (!matter || !isOpen(matter) || !matter.approved) return;
    // 会话又在做了：等它停下再看。已经交回了，交回之前停下的会话不用再看。
    const isHandedBack = matter.waiting?.kind === "handed";
    const current = events.filter(
      (event) =>
        isCurrent(matter, event) &&
        !(isHandedBack && event.kind === "stopped" && !event.userSaid.length),
    );
    if (events.length ? !current.length : hasMovingWork(matter)) return;
    const owner = ownerOf(matter);
    const { isAuto, dailyLimit } = deps.settings(owner);
    // 交来的活和说的话不是它自己要推进的，关了自动推进也照样接。
    const isOwnPush = !current.some(isNote);
    if (
      (!isAuto && isOwnPush) ||
      (dailyLimit > 0 && usedToday(owner) >= dailyLimit)
    ) {
      await handOver(
        matterId,
        `${wakeLine(matter, current)}。${isAuto || !isOwnPush ? "今天的自动推进次数用完了" : "没有开自动推进"}，说一声我就接着看。`,
        "limit",
      );
      return;
    }
    countOne(owner);
    const line = wakeLine(matter, current);
    const childOf = (workId: string) => {
      const id = matter.works.find((work) => work.id === workId)?.matterId;
      return id ? matters.get(id) : undefined;
    };
    try {
      await threads.ensure(matter.id, matter.title);
      await threads.ask(
        matter.id,
        {
          visible: line,
          folded: wakeNote(
            matter,
            current,
            deps.asks(owner),
            childOf,
            deps.hasSessions?.(owner) ?? true,
          ),
          trigger: { kind: "work", text: line },
        },
        limitOf(deps.settings(owner)),
      );
    } catch (cause) {
      if (disposed || deps.isExiting?.()) return;
      await handOver(
        matterId,
        `「${deps.nameOf?.(owner) ?? "Supervisor"}」没有做完：${describeUnknownError(cause)}`,
        "failed",
      );
    }
  }

  /** 主对话里记下了一件事却没问他要不要开始：他会以为已经在做了，让它当场说清楚。 */
  async function askToStart({ threadId, startedAt, reply }: EndedTurn) {
    const opened = matters.store
      .getState()
      .items.filter(
        (matter) =>
          isOpen(matter) &&
          isOwnedBy(matter, threadId) &&
          matter.createdAt >= startedAt &&
          matter.waiting?.kind === "start",
      );
    if (!opened.length || !reply || hasAsked(reply) || deps.isExiting?.())
      return;
    // 用户设了直接开始：它没有问什么，就是忘了开始，替它补上。
    if (deps.startsDirectly?.()) {
      for (const matter of opened)
        await actions.approve(matter.id, directBasis(matter));
      return;
    }
    const names = opened.map(({ title }) => `「${title}」`).join("");
    await threads.ask(
      threadId,
      {
        visible: `${names}还没有开始`,
        folded: `${names}已经记下，但用户还没点头，没有开始。你刚才那段话没问他，他会以为已经在做了。现在用一两句话说清楚：还没开始，打算怎么安排，要不要开始。刚才说过的不用重复，不调用工具，说完停下等他。`,
        trigger: { kind: "work", text: `${names}还没有开始` },
      },
      limitOf(deps.settings(threadId)),
    );
  }

  /** 他说了通过，那件事却还停在等他验收：多半以为自己收尾了，让它当场补上。 */
  async function askToEnd({ threadId, startedAt, trigger, reply }: EndedTurn) {
    if (!soundsAccepted(trigger.text)) return;
    const isMeant = (matter: Matter) =>
      matter.id === threadId ||
      (isOwnedBy(matter, threadId) &&
        `${trigger.text}\n${reply}`.includes(matter.title));
    const left = matters.store
      .getState()
      .items.filter(
        (matter) =>
          isOpen(matter) &&
          matter.waiting?.kind === "review" &&
          matter.waiting.at < startedAt &&
          isMeant(matter),
      );
    if (!left.length || deps.isExiting?.()) return;
    const names = left.map(({ title }) => `「${title}」`).join("");
    await threads.ask(
      threadId,
      {
        visible: `${names}还没有收尾`,
        folded: `${names}还在等用户验收，没有结束。他刚才说：\n${quoted(trigger.text)}\n这是通过的意思，现在就用 matter_end 结束（${left.map(({ id }) => `id 写 ${id}`).join("；")}），userSaid 照抄他那句，再用一句话告诉他收尾了。他是要改的，现在就安排人改。都不是的，不调用工具，只回「好」。`,
        trigger: { kind: "work", text: `${names}还没有收尾` },
      },
      limitOf(deps.settings(threadId)),
    );
  }

  /** 事项对话里一轮结束：没有落到任何一处的，转成等人，不悄悄停住。 */
  async function settle(turn: EndedTurn) {
    if (turn.outcome === "completed") failures.delete(turn.threadId);
    await matters.settled();
    const isAnswered =
      turn.trigger.kind === "user" && turn.outcome === "completed";
    if (isAnswered) await askToEnd(turn).catch(() => {});
    if (isLeadThread(turn.threadId)) {
      if (isAnswered) await askToStart(turn).catch(() => {});
      return;
    }
    const matter = matters.get(turn.threadId);
    if (!matter || !isOpen(matter) || !matter.approved || deps.isExiting?.())
      return;
    const isMoving = hasMovingWork(matter) || waiting.has(matter.id);
    if (matter.waiting) {
      if (
        turn.trigger.kind !== "user" &&
        !isMoving &&
        isPressing(matter.waiting)
      )
        deps.onNeedsUser(matter);
      return;
    }
    if (isMoving) return;
    // 他在这一轮里说过话，已经知道情况；后台来看的才算有新情况。
    const said = turn.trigger.kind === "user" ? turn.trigger.text : "";
    if (turn.outcome !== "failed" && (await actions.askAgain(matter.id, said)))
      return;
    const reason =
      turn.outcome === "completed"
        ? turn.reply || "看过了，没有写下结论"
        : turn.outcome === "cancelled"
          ? "你让它停下了。要接着推进，说一声就行。"
          : `没有做完：${turn.error || "Agent 出错"}`;
    const text = reason.length > 400 ? `${reason.slice(0, 400)}…` : reason;
    // Supervisor 交来的，Bot 说完一段没落到一处：交给 Supervisor 看，不直接摆给用户。
    const isForSupervisor =
      matter.parent !== undefined &&
      turn.outcome === "completed" &&
      turn.trigger.kind !== "user";
    await actions.wait(
      matter.id,
      turn.outcome === "failed"
        ? said
          ? { kind: "failed", text }
          : failedAt(matter, text)
        : {
            kind: isForSupervisor ? "upward" : "question",
            ...(said ? { isHeard: true as const } : {}),
            text,
          },
    );
    const latest = matters.get(matter.id);
    if (
      latest?.waiting &&
      !isUpward(latest.waiting.kind) &&
      turn.trigger.kind !== "user"
    )
      deps.onNeedsUser(latest);
  }

  // 对话空下来了，看排着的。
  const stop = threads.store.subscribe((next, previous) => {
    const isChanged =
      next.running !== previous.running || next.asking !== previous.asking;
    if (isChanged && waiting.size) pump();
  });

  return {
    store,
    wake,
    forget,
    settle,
    usedToday,
    dispose: () => {
      disposed = true;
      stop();
    },
  };
}

export type Waker = ReturnType<typeof createWaker>;
