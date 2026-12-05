/**
 * 任务看板只读感知辅助（会话索引、内存会话裁剪、快照格式化与 Git 摘要格式化）。
 *
 * - 优先读当前窗口内存中的活跃会话（拿到实时进展与待确认卡点）；
 * - 未打开的历史会话交给 Rust 侧 `session_snapshot_inspect` 在后台线程读 `messages.json` 并裁剪；
 * - 绝不暗中拉起 ACP 进程。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import type {
  SessionSnapshotOutlineItem,
  SessionSnapshotOverviewItem,
  SessionSnapshotToolDigest,
  SessionSnapshotTurnDigest,
} from "../../host/types.ts";
import type {
  LiveSessionSnapshot,
  ProjectService,
} from "../../project/service.ts";
import {
  indexActivity,
  linkStatus,
  type LinkStatus,
} from "../board/sessionStatus.ts";
import type { BoardTask } from "../board/state.ts";

export interface KnownSession {
  readonly sessionId: string;
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly title: string;
  readonly updatedAt: string | null;
  readonly status: LinkStatus | null;
  readonly linkedTaskIds: readonly string[];
}

const statusLabel: Readonly<Record<LinkStatus, string>> = {
  waiting: "待处理",
  failed: "出错",
  unread: "已完成未查看",
  running: "运行中",
  cancelled: "已停止",
};

const MAX_LIVE_OUTLINE_TURNS = 80;
const MAX_LIVE_SEARCH_HITS = 10;
const MAX_TOTAL_READ_CHARS = 20_000;

function truncateChars(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (!trimmed || maxChars <= 0) return "";
  // UTF-16 长度不超上限时码点数必然也不超，直接返回。
  if (trimmed.length <= maxChars) return trimmed;
  let count = 0;
  let end = 0;
  for (const char of trimmed) {
    if (count === maxChars) return `${trimmed.slice(0, end)}…`;
    count += 1;
    end += char.length;
  }
  return trimmed;
}

function singleLinePreview(text: string, maxChars: number): string {
  return truncateChars(text.replace(/\s+/g, " ").trim(), maxChars);
}

/** 构造与 SessionFactory / session_layout.rs 完全一致的本地快照 scope。 */
export function snapshotScopeOf(
  session: Pick<KnownSession, "workspacePath" | "agentKey" | "sessionId">,
): string {
  const target = `${pathKey(session.workspacePath)}#${session.sessionId}`;
  return session.agentKey ? JSON.stringify([session.agentKey, target]) : target;
}

/** 汇总看板关联会话、项目目录缓存与活跃会话状态，按 sessionId 索引。 */
export function indexKnownSessions(
  tasks: readonly BoardTask[],
  project: ProjectService,
): readonly KnownSession[] {
  const activity = indexActivity(
    project.sessions.activity?.getState().entries ?? {},
  );
  const catalog = project.sessions.catalog?.getState();
  const defaultAgentKey = catalog?.agentKey ?? "";
  const archived = project.sessions.archive?.getState().archivedSessions;

  type MutableEntry = {
    sessionId: string;
    workspacePath: string;
    agentKey: string;
    title: string;
    updatedAt: string | null;
    linkedTaskIds: Set<string>;
  };

  const byId = new Map<string, MutableEntry>();
  const upsert = (input: {
    sessionId: string;
    workspacePath: string;
    agentKey: string;
    title?: string;
    updatedAt?: string | null;
    taskId?: string;
  }) => {
    if (!input.sessionId) return;
    const existing = byId.get(input.sessionId);
    if (existing) {
      if (!existing.workspacePath && input.workspacePath)
        existing.workspacePath = input.workspacePath;
      if (!existing.agentKey && input.agentKey)
        existing.agentKey = input.agentKey;
      if (!existing.title && input.title) existing.title = input.title;
      if (!existing.updatedAt && input.updatedAt)
        existing.updatedAt = input.updatedAt;
      if (input.taskId) existing.linkedTaskIds.add(input.taskId);
      return;
    }
    byId.set(input.sessionId, {
      sessionId: input.sessionId,
      workspacePath: input.workspacePath,
      agentKey: input.agentKey,
      title: input.title ?? "",
      updatedAt: input.updatedAt ?? null,
      linkedTaskIds: new Set(input.taskId ? [input.taskId] : []),
    });
  };

  // 1. 看板已关联会话（最准确）
  for (const task of tasks) {
    for (const link of task.sessions) {
      upsert({
        sessionId: link.sessionId,
        workspacePath: link.workspacePath,
        agentKey: link.agentKey,
        title: link.title || task.title,
        taskId: task.id,
      });
    }
  }

  // 2. 项目侧栏会话目录缓存
  if (catalog?.sessionsByPath) {
    for (const [workspacePath, list] of Object.entries(
      catalog.sessionsByPath,
    )) {
      for (const item of list) {
        if (archived?.has(item.id) && !byId.has(item.id)) continue;
        upsert({
          sessionId: item.id,
          workspacePath,
          agentKey: defaultAgentKey,
          title: item.title,
          updatedAt: item.updatedAt,
        });
      }
    }
  }

  // 3. 当前窗口活跃会话表
  const entries = project.sessions.activity?.getState().entries ?? {};
  for (const entry of Object.values(entries)) {
    if (!entry.sessionId || entry.externallyManaged) continue;
    upsert({
      sessionId: entry.sessionId,
      workspacePath: entry.project,
      agentKey: entry.agentKey ?? defaultAgentKey,
    });
  }

  return [...byId.values()]
    .map((entry): KnownSession => {
      const act = activity({
        workspacePath: entry.workspacePath,
        agentKey: entry.agentKey,
        sessionId: entry.sessionId,
      });
      return {
        sessionId: entry.sessionId,
        workspacePath: entry.workspacePath,
        agentKey: entry.agentKey,
        title: entry.title || entry.sessionId,
        updatedAt: entry.updatedAt,
        status: linkStatus(act),
        linkedTaskIds: [...entry.linkedTaskIds],
      };
    })
    .sort((a, b) => {
      const aActive = a.status ? 1 : 0;
      const bActive = b.status ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    });
}

interface RawLiveTurn {
  readonly turn: number;
  createdAt?: string;
  readonly userParts: string[];
  readonly assistantParts: string[];
  readonly editedFiles: Set<string>;
  failedTools: number;
  readonly tools: SessionSnapshotToolDigest[];
}

function parseLiveTurns(
  items: LiveSessionSnapshot["items"],
): readonly RawLiveTurn[] {
  const turns: RawLiveTurn[] = [];
  for (const item of items) {
    if (item.kind === "user") {
      const text = item.display?.visible?.trim() || item.text.trim();
      const turn: RawLiveTurn = {
        turn: turns.length + 1,
        createdAt: item.createdAt || undefined,
        userParts: text ? [text] : [],
        assistantParts: [],
        editedFiles: new Set(),
        failedTools: 0,
        tools: [],
      };
      turns.push(turn);
      continue;
    }
    if (item.kind === "assistant") {
      const text = item.text.trim();
      if (!text) continue;
      if (!turns.length) {
        turns.push({
          turn: 1,
          createdAt: item.createdAt || undefined,
          userParts: [],
          assistantParts: [],
          editedFiles: new Set(),
          failedTools: 0,
          tools: [],
        });
      }
      const current = turns[turns.length - 1]!;
      if (!current.createdAt && item.createdAt)
        current.createdAt = item.createdAt;
      current.assistantParts.push(text);
      continue;
    }
    if (item.kind === "tool") {
      if (!turns.length) {
        turns.push({
          turn: 1,
          userParts: [],
          assistantParts: [],
          editedFiles: new Set(),
          failedTools: 0,
          tools: [],
        });
      }
      const current = turns[turns.length - 1]!;
      if (item.status === "failed") current.failedTools += 1;
      const files = new Set<string>();
      for (const loc of item.locations ?? []) {
        if (loc.path?.trim()) files.add(loc.path.trim());
      }
      if (
        item.edit &&
        "path" in item.edit &&
        typeof item.edit.path === "string" &&
        item.edit.path.trim()
      ) {
        files.add(item.edit.path.trim());
      }
      const fileList = [...files].slice(0, 6);
      if (
        item.toolKind === "edit" ||
        item.toolKind === "delete" ||
        item.toolKind === "move" ||
        Boolean(item.edit)
      ) {
        for (const f of fileList) current.editedFiles.add(f);
      }
      current.tools.push({
        title: truncateChars(item.title || item.toolName || "tool", 120),
        status: item.status ?? undefined,
        files: fileList.length ? fileList : undefined,
      });
    }
  }
  return turns;
}

function toDigest(
  raw: RawLiveTurn,
  maxChars: number,
  includeTools: boolean,
): SessionSnapshotTurnDigest {
  return {
    turn: raw.turn,
    createdAt: raw.createdAt,
    user: truncateChars(raw.userParts.join("\n"), maxChars),
    assistant: truncateChars(raw.assistantParts.join("\n\n"), maxChars),
    editedFiles: raw.editedFiles.size
      ? [...raw.editedFiles].slice(0, 8)
      : undefined,
    failedTools: raw.failedTools,
    toolCount: raw.tools.length,
    tools: includeTools ? raw.tools.slice(0, 15) : undefined,
  };
}

export function extractLiveOverview(
  scope: string,
  live: LiveSessionSnapshot,
  recentTurns: number,
  maxChars: number,
): SessionSnapshotOverviewItem {
  const turns = parseLiveTurns(live.items);
  const total = turns.length;
  const start = Math.max(0, total - recentTurns);
  const lastActivityAt = [...turns]
    .reverse()
    .find((t) => t.createdAt)?.createdAt;
  return {
    scope,
    found: true,
    totalTurns: total,
    lastActivityAt,
    firstTurn: start > 0 ? toDigest(turns[0]!, maxChars, false) : undefined,
    recentTurns: turns.slice(start).map((t) => toDigest(t, maxChars, false)),
  };
}

export function extractLiveOutline(live: LiveSessionSnapshot): {
  readonly found: true;
  readonly totalTurns: number;
  readonly truncated: boolean;
  readonly turns: readonly SessionSnapshotOutlineItem[];
} {
  const all = parseLiveTurns(live.items);
  const truncated = all.length > MAX_LIVE_OUTLINE_TURNS;
  const slice = truncated ? all.slice(-MAX_LIVE_OUTLINE_TURNS) : all;
  return {
    found: true,
    totalTurns: all.length,
    truncated,
    turns: slice.map((t) => ({
      turn: t.turn,
      createdAt: t.createdAt,
      userPreview: singleLinePreview(t.userParts.join(" "), 100),
      assistantPreview: singleLinePreview(t.assistantParts.join(" "), 140),
      editedFiles: t.editedFiles.size
        ? [...t.editedFiles].slice(0, 6)
        : undefined,
      failedTools: t.failedTools,
      toolCount: t.tools.length,
    })),
  };
}

export function extractLiveRead(
  live: LiveSessionSnapshot,
  options: {
    readonly fromTurn?: number;
    readonly toTurn?: number;
    readonly query?: string;
    readonly includeTools: boolean;
    readonly maxChars: number;
  },
): {
  readonly found: true;
  readonly totalTurns: number;
  readonly truncated: boolean;
  readonly turns: readonly SessionSnapshotTurnDigest[];
} {
  const all = parseLiveTurns(live.items);
  const needle = options.query?.trim().toLowerCase();
  let selected: readonly RawLiveTurn[];
  if (needle) {
    selected = all
      .filter(
        (t) =>
          t.userParts.some((p) => p.toLowerCase().includes(needle)) ||
          t.assistantParts.some((p) => p.toLowerCase().includes(needle)) ||
          [...t.editedFiles].some((f) => f.toLowerCase().includes(needle)) ||
          t.tools.some((tl) => tl.title.toLowerCase().includes(needle)),
      )
      .slice(0, MAX_LIVE_SEARCH_HITS);
  } else if (options.fromTurn !== undefined || options.toTurn !== undefined) {
    const from = Math.max(1, options.fromTurn ?? 1);
    const to = Math.max(from, options.toTurn ?? all.length);
    selected = all.filter((t) => t.turn >= from && t.turn <= to);
  } else {
    selected = all.slice(-5);
  }

  let usedChars = 0;
  let truncated = false;
  const out: SessionSnapshotTurnDigest[] = [];
  for (const raw of selected) {
    const digest = toDigest(raw, options.maxChars, options.includeTools);
    const size = digest.user.length + digest.assistant.length;
    if (out.length > 0 && usedChars + size > MAX_TOTAL_READ_CHARS) {
      truncated = true;
      break;
    }
    usedChars += size;
    out.push(digest);
  }
  return {
    found: true,
    totalTurns: all.length,
    truncated,
    turns: out,
  };
}

function liveBlockerNote(live?: LiveSessionSnapshot): string {
  if (!live) return "";
  const flags: string[] = [];
  if (live.isAgentRunning) flags.push("正在生成回复");
  if (live.isAwaitingUser) flags.push("等待用户确认/回答");
  if (live.turnError) flags.push(`轮次报错：${live.turnError}`);
  if (live.connectionFailure) flags.push(`连接失败：${live.connectionFailure}`);
  if (live.agentCrashed) flags.push(`Agent 异常退出：${live.agentCrashed}`);
  return flags.join("；");
}

function formatTurnBlock(turn: SessionSnapshotTurnDigest): string {
  const meta: string[] = [];
  if (turn.editedFiles?.length)
    meta.push(`改动：${turn.editedFiles.join(", ")}`);
  if (turn.failedTools > 0) meta.push(`失败工具 ${turn.failedTools}`);
  else if (turn.toolCount > 0) meta.push(`工具 ${turn.toolCount}`);
  const header = `  [第 ${turn.turn} 轮${turn.createdAt ? ` · ${turn.createdAt.slice(0, 16).replace("T", " ")}` : ""}${meta.length ? ` · ${meta.join(" / ")}` : ""}]`;
  const lines = [header];
  if (turn.user) lines.push(`    用户：${turn.user}`);
  if (turn.assistant) lines.push(`    助手：${turn.assistant}`);
  if (turn.tools?.length) {
    const toolLines = turn.tools.map(
      (t) =>
        `      - ${t.title}${t.status ? ` (${t.status})` : ""}${t.files?.length ? ` [${t.files.join(", ")}]` : ""}`,
    );
    lines.push("    工具调用：", ...toolLines);
  }
  return lines.join("\n");
}

export function formatSessionOverview(
  session: KnownSession,
  overview: SessionSnapshotOverviewItem,
  projectName: string,
  live?: LiveSessionSnapshot,
): string {
  const statusText = session.status
    ? statusLabel[session.status]
    : "未打开/空闲";
  const blocker = liveBlockerNote(live);
  const header = [
    `### [${session.sessionId}] ${session.title}`,
    `项目：${projectName} | 状态：${statusText}${session.linkedTaskIds.length ? ` | 关联任务：${session.linkedTaskIds.join(", ")}` : " | 未关联任务"}${overview.found ? ` | 共 ${overview.totalTurns} 轮` : ""}`,
    ...(blocker ? [`卡点提示：${blocker}`] : []),
  ];
  if (!overview.found) {
    return [
      ...header,
      "（该会话尚未在本地打开过，无本地消息快照；如需查看请提示用户在桌面端打开一次。）",
    ].join("\n");
  }
  if (overview.totalTurns === 0) {
    return [...header, "（会话暂无对话内容）"].join("\n");
  }
  const body: string[] = [];
  if (overview.firstTurn) {
    body.push("  — 初始需求 —", formatTurnBlock(overview.firstTurn));
    if (
      overview.recentTurns.length > 0 &&
      overview.recentTurns[0]!.turn > overview.firstTurn.turn + 1
    ) {
      body.push(
        `  …（中间省略第 ${overview.firstTurn.turn + 1}～${overview.recentTurns[0]!.turn - 1} 轮，可用 board_session_outline 或 board_session_read 深入查看）`,
      );
    }
  }
  for (const turn of overview.recentTurns) {
    body.push(formatTurnBlock(turn));
  }
  return [...header, ...body].join("\n");
}

export function formatSessionOutline(
  session: KnownSession,
  outline: {
    readonly found: boolean;
    readonly totalTurns: number;
    readonly truncated: boolean;
    readonly turns: readonly SessionSnapshotOutlineItem[];
  },
  projectName: string,
  live?: LiveSessionSnapshot,
): string {
  const blocker = liveBlockerNote(live);
  const head = [
    `会话 [${session.sessionId}]「${session.title}」（${projectName}）`,
    ...(blocker ? [`卡点提示：${blocker}`] : []),
  ];
  if (!outline.found) {
    return [...head, "该会话尚未在本地打开过，无本地消息快照。"].join("\n");
  }
  if (!outline.turns.length) {
    return [...head, "会话暂无对话轮次。"].join("\n");
  }
  const lines = outline.turns.map((t) => {
    const marks: string[] = [];
    if (t.editedFiles?.length)
      marks.push(`改:${t.editedFiles.slice(0, 3).join(",")}`);
    if (t.failedTools > 0) marks.push(`失败工具:${t.failedTools}`);
    else if (t.toolCount > 0) marks.push(`工具:${t.toolCount}`);
    const markText = marks.length ? ` [${marks.join(" | ")}]` : "";
    return `- #${t.turn}${markText} 问：${t.userPreview || "（无）"} → 答：${t.assistantPreview || "（无）"}`;
  });
  return [
    ...head,
    `共 ${outline.totalTurns} 轮${outline.truncated ? `（仅展示最近 ${outline.turns.length} 轮）` : ""}：`,
    ...lines,
  ].join("\n");
}

export function formatSessionRead(
  session: KnownSession,
  read: {
    readonly found: boolean;
    readonly totalTurns: number;
    readonly truncated: boolean;
    readonly turns: readonly SessionSnapshotTurnDigest[];
  },
  projectName: string,
  live?: LiveSessionSnapshot,
): string {
  const blocker = liveBlockerNote(live);
  const head = [
    `会话 [${session.sessionId}]「${session.title}」（${projectName}，共 ${read.totalTurns} 轮）`,
    ...(blocker ? [`卡点提示：${blocker}`] : []),
  ];
  if (!read.found) {
    return [...head, "该会话尚未在本地打开过，无本地消息快照。"].join("\n");
  }
  if (!read.turns.length) {
    return [...head, "未找到匹配的对话轮次。"].join("\n");
  }
  const body = read.turns.map(formatTurnBlock);
  if (read.truncated) {
    body.push(
      "（输出达到长度上限，已截断后续轮次；可缩小 fromTurn/toTurn 区间分段读取。）",
    );
  }
  return [...head, ...body].join("\n");
}
