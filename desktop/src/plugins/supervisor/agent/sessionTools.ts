/**
 * 会话工具：找会话、读会话。
 *
 * - 派活前找能用的旧会话，和看一段时间里做了什么，用的是同一份本机记录；
 * - 给 Agent 看的时间都是本地时间；
 * - Supervisor 自己的对话标明是它的，不写所在目录。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type {
  SessionReading,
  SessionReadRequest,
  SessionRecordTurn,
  SessionTimeRange,
} from "../../host/types.ts";
import type { LiveSessionSnapshot } from "../../project/service.ts";
import type { SessionCandidate, SessionFinder } from "../sessions/finder.ts";

type ToolArgs = Readonly<Record<string, unknown>>;

const maxRead = 12;
const detailChars = { outline: 120, brief: 420, full: 4000 } as const;

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
const whole = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value)))
    : undefined;
const ids = (value: unknown) =>
  Array.isArray(value) ? value.map(text).filter(Boolean) : [];

const two = (value: number) => String(value).padStart(2, "0");
const clock = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
const weekday = (at: Date) => `周${"日一二三四五六"[at.getDay()]}`;

/** 本地时间转成绝对时间；只写日期的终点包含那一整天。 */
function pointOf(value: unknown, name: "from" | "to"): Date | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::\d{2})?)?$/.exec(raw);
  const [, year, month, day, hour, minute] = (match ?? []).map(Number);
  const isWholeDay = !match?.[4];
  const at = new Date(
    year!,
    month! - 1,
    day! + (isWholeDay && name === "to" ? 1 : 0),
    isWholeDay ? 0 : hour,
    isWholeDay ? 0 : minute,
  );
  const written = new Date(year!, month! - 1, day);
  if (
    !match ||
    written.getMonth() !== month! - 1 ||
    written.getDate() !== day ||
    (!isWholeDay && (hour! > 23 || minute! > 59))
  )
    throw new Error(
      `${name} 应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm 的本地时间：${raw}`,
    );
  return at;
}

function rangeOf(args: ToolArgs): SessionTimeRange | undefined {
  const from = pointOf(args.from, "from");
  const to = pointOf(args.to, "to");
  if (!from && !to) return undefined;
  if (from && to && from >= to) throw new Error("from 要早于 to");
  return {
    ...(from ? { from: from.toISOString() } : {}),
    ...(to ? { to: to.toISOString() } : {}),
  };
}

/** 应用自带的指令：换成怎么说，和用户自己写的部分；不是的为空。 */
type StockWords = (
  said: string,
) => { readonly who: string; readonly text: string } | undefined;
const spoken = ({ isNotice, user }: SessionRecordTurn, stock: StockWords) =>
  isNotice
    ? { who: "程序提示", text: user }
    : (stock(user) ?? { who: "用户", text: user });

function turnText(
  turn: SessionRecordTurn,
  isOutline: boolean,
  stock: StockWords,
): string {
  const { who, text: said } = spoken(turn, stock);
  const at = turn.createdAt ? ` ${clock(new Date(turn.createdAt))}` : "";
  const marks = [
    ...(turn.editedFiles?.length
      ? [`改了 ${turn.editedFiles.join("、")}`]
      : []),
    ...(turn.failedTools ? [`${turn.failedTools} 次工具失败`] : []),
  ];
  const head = `[第 ${turn.turn} 轮${at}]${marks.length ? ` ${marks.join("；")}` : ""}`;
  if (isOutline) {
    const line = (value: string) => value.replace(/\s+/g, " ") || "（无）";
    return `${head} ${who}：${line(said)} → 回复：${line(turn.assistant)}`;
  }
  return [
    head,
    ...(turn.user ? [`${who}：${said}`] : []),
    ...(turn.assistant ? [`回复：${turn.assistant}`] : []),
    ...(turn.tools ?? []).map(
      ({ title, status, files }) =>
        `- ${title}${status ? `（${status}）` : ""}${files?.length ? ` ${files.join("、")}` : ""}`,
    ),
  ].join("\n");
}

export function createSessionTools(deps: {
  readonly finder: Pick<SessionFinder, "find">;
  readonly read:
    | ((request: SessionReadRequest) => Promise<readonly SessionReading[]>)
    | undefined;
  readonly live: (
    session: Pick<SessionCandidate, "workspacePath" | "agentKey" | "sessionId">,
  ) => LiveSessionSnapshot | undefined;
  readonly resolveProject: (input: string) => string | null;
  readonly projectName: (path: string) => string | undefined;
  /** 看板任务关联的会话；没有这个任务时返回空。 */
  readonly taskSessions: (taskId: string) => readonly string[] | undefined;
  readonly stock?: StockWords;
  readonly now?: () => Date;
}) {
  const stock = deps.stock ?? (() => undefined);
  const { finder } = deps;

  /** 标题、归属和现在的情况：找和读都要先说清是哪个会话。 */
  const identify = (session: SessionCandidate): readonly string[] => [
    `[${session.sessionId}] ${session.title}`,
    [
      session.isOwn
        ? "你自己和用户的对话"
        : // 写上路径，要看代码时不用再满盘找目录。
          `项目 ${deps.projectName(session.workspacePath) ?? basenameOf(session.workspacePath)}（${session.workspacePath}）`,
      session.updatedAt
        ? `最后活动 ${clock(new Date(session.updatedAt))}`
        : "最后活动时间未知",
      session.agentName,
      ...(session.externalSource
        ? [`不是在 AAW 里开的，来自本机 ${session.externalSource} 的历史记录`]
        : []),
      ...(session.state ? [session.state] : []),
      ...(session.isArchived ? ["已归档"] : []),
    ].join(" · "),
    ...(session.run
      ? [`属于工作流「${session.run.title}」，负责「${session.run.step}」`]
      : []),
    ...(session.matter
      ? [`正用于事项「${session.matter.title}」：${session.matter.status}`]
      : []),
    ...(session.tasks.length ? [`看板任务：${session.tasks.join("、")}`] : []),
  ];

  const filesOf = (session: SessionCandidate): readonly string[] => [
    ...(session.editedFiles.length
      ? [
          `改过：${session.editedFiles.slice(0, 8).join("、")}${session.editedFiles.length > 8 ? ` 等 ${session.editedFiles.length} 个文件` : ""}`,
        ]
      : []),
    ...(session.uncommitted.length
      ? [`其中还没提交：${session.uncommitted.slice(0, 8).join("、")}`]
      : []),
  ];

  /** 那段时间里做了什么。 */
  const spanOf = ({ span }: SessionCandidate): readonly string[] =>
    !span
      ? []
      : span.turns
        ? [
            `这段时间有 ${span.turns} 轮对话（第 ${span.firstTurn}${span.lastTurn > span.firstTurn ? `～${span.lastTurn}` : ""} 轮）`,
            ...span.asks.map((ask) => `- 用户说：${ask}`),
          ]
        : ["这段时间更新过，没有带时间的对话记录"];

  /** 能不能接着用的依据。 */
  const reuseOf = (session: SessionCandidate): readonly string[] =>
    session.isOwn ? ["只能参考，不能接着用或分出"] : reuseFacts(session);
  const reuseFacts = (session: SessionCandidate): readonly string[] => [
    session.contextPercent === null
      ? "上下文用量未知"
      : `上下文已用 ${session.contextPercent}%`,
    session.blocked
      ? `不能接着用：${session.blocked}`
      : "可以接着用（只能做它所在项目的事）",
    session.forkBlocked
      ? `不能分出：${session.forkBlocked}`
      : "可以分出新会话（只能做它所在项目的事）",
    ...(session.history.length
      ? [`在这些事项里做完过：${session.history.join("、")}`]
      : []),
  ];

  async function find(args: ToolArgs): Promise<string> {
    const range = rangeOf(args);
    const queries = [...ids(args.queries), text(args.query)].filter(Boolean);
    const offset = whole(args.offset, 0, 10_000) ?? 0;
    const { total, sessions, isIncomplete } = await finder.find({
      queries,
      project: deps.resolveProject(text(args.project)),
      range,
      isActive: args.isActive === true,
      offset,
      limit: whole(args.limit, 1, 50) ?? (range ? 30 : 8),
    });
    const now = deps.now?.() ?? new Date();
    const head = `现在是 ${clock(now)} ${weekday(now)}。`;
    const incomplete = isIncomplete
      ? "本机的外部会话历史较多，这次没有搜完，可能漏掉较早的会话。指定项目再搜一次会更全。"
      : "";
    if (!sessions.length)
      return `${head}${total ? `一共 ${total} 个，后面没有了。` : queries.length ? "没有找到会话。换几种说法再找：代码里的名字、文件名、用户当时可能的说法。" : "没有找到会话。"}${incomplete}`;
    const shown = offset + sessions.length;
    return [
      `${head}找到 ${total} 个会话${total > sessions.length ? `，这是第 ${offset + 1}～${shown} 个` : ""}${queries.length ? "，越靠前越相关" : "，最近的在前"}：`,
      ...sessions.map(
        (session) =>
          `- ${[
            ...identify(session),
            ...(session.matched.length
              ? [`对上了：${session.matched.join("、")}`]
              : []),
            ...(session.snippet
              ? [`第 ${session.turn} 轮提到：${session.snippet}`]
              : []),
            ...spanOf(session),
            ...filesOf(session),
            ...(range ? [] : reuseOf(session)),
          ].join("\n  ")}`,
      ),
      ...(shown < total
        ? [`还有 ${total - shown} 个，用 offset 往下翻。`]
        : []),
      ...(incomplete ? [incomplete] : []),
    ].join("\n");
  }

  /** 正停在哪里，记录里看不出来。 */
  function stuckAt(session: SessionCandidate): readonly string[] {
    const live = deps.live(session);
    const reason =
      live?.turnError ?? live?.connectionFailure ?? live?.agentCrashed;
    return reason ? [`出错原因：${reason}`] : [];
  }

  async function read(args: ToolArgs): Promise<string> {
    const wanted = [
      ...new Set([
        ...ids(args.sessionIds),
        ...ids(args.taskIds).flatMap((taskId) => {
          const linked = deps.taskSessions(taskId);
          if (!linked) throw new Error(`没有找到看板任务：${taskId}`);
          return linked;
        }),
      ]),
    ];
    if (!wanted.length)
      return ids(args.taskIds).length
        ? "这些任务没有关联会话。"
        : "请给出 sessionIds 或 taskIds。";
    if (!deps.read) throw new Error("本机会话记录不可用");
    const picked = wanted.slice(0, maxRead);
    const range = rangeOf(args);
    const detail =
      args.detail === "outline" || args.detail === "full"
        ? args.detail
        : "brief";
    const fromTurn = whole(args.fromTurn, 1, 1_000_000);
    const toTurn = whole(args.toTurn, 1, 1_000_000);
    const query = text(args.query);
    const { sessions } = await finder.find({
      sessionIds: picked,
      limit: maxRead,
    });
    // 目录要看全，不止最近几轮。
    const isWhole = !range && !fromTurn && !toTurn && !query;
    const readings = await deps.read({
      scopes: sessions.map(scopeOf),
      ...range,
      ...(fromTurn ? { fromTurn } : {}),
      ...(toTurn ? { toTurn } : {}),
      ...(query ? { query } : {}),
      ...(isWhole && detail === "outline" ? { recentTurns: 80 } : {}),
      includeTools: args.includeTools === true,
      maxChars: detailChars[detail],
    });
    const found = new Map(
      sessions.map((session, index) => [
        session.sessionId,
        { session, reading: readings[index] },
      ]),
    );
    const sections = picked.map((sessionId) => {
      const entry = found.get(sessionId);
      if (!entry) return `### [${sessionId}]\n没有找到这个会话。`;
      const { session, reading } = entry;
      const head = [
        `### ${identify(session).join("\n")}`,
        ...stuckAt(session),
        ...(reading?.found ? [`共 ${reading.totalTurns} 轮`] : []),
      ];
      if (!reading?.found)
        return [...head, "本机没有它的对话记录。"].join("\n");
      if (!reading.turns.length)
        return [...head, "没有符合条件的轮次。"].join("\n");
      const missing = reading.matchedTurns - reading.turns.length;
      return [
        ...head,
        ...reading.turns.map((turn) =>
          turnText(turn, detail === "outline", stock),
        ),
        ...(missing > 0
          ? [`还有 ${missing} 轮没有放下，缩小轮次或少读几个会话再看。`]
          : []),
      ].join("\n");
    });
    return [
      ...sections,
      ...(wanted.length > maxRead
        ? [
            `一次最多读 ${maxRead} 个会话，还没读的：${wanted.slice(maxRead).join("、")}`,
          ]
        : []),
    ].join("\n\n");
  }

  return { find, read };
}

/** 会话记录在本机的标识。 */
export const scopeOf = ({
  agentId,
  workspacePath,
  sessionId,
}: Pick<SessionCandidate, "agentId" | "workspacePath" | "sessionId">) =>
  JSON.stringify([agentId, `${pathKey(workspacePath)}#${sessionId}`]);
