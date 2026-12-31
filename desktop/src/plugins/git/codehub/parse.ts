import type {
  CodehubFileChange,
  CodehubRequestDetail,
  CodehubThread,
  CodehubUser,
  CodehubProjectInfo,
} from "./types.ts";
import { codehubFailure } from "./errors.ts";

type Row = Record<string, unknown>;
function row(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}
function str(v: unknown) {
  return typeof v === "string" && v.trim() ? v : undefined;
}
function count(v: unknown) {
  const n = typeof v === "number" ? v : Number(str(v));
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
function flag(value: unknown) {
  return value === true || value === 1 || value === "true";
}
function author(value: unknown) {
  const person = row(value);
  return (
    str(person.username) ?? str(person.login) ?? str(person.name) ?? str(value)
  );
}
function assertSuccess(data: Row) {
  const error = row(data.error);
  const code =
    count(data.statusCode ?? data.status_code) ??
    count(data.status) ??
    count(data.code) ??
    count(error.code);
  if (
    data.success === false ||
    data.error ||
    (code !== undefined && code >= 400 && code < 600)
  ) {
    const diagnostic = [
      data.message,
      data.msg,
      data.code,
      data.error,
      error.message,
      error.code,
    ]
      .map(str)
      .join(" ");
    throw codehubFailure(diagnostic, code);
  }
}
export function unwrap(value: unknown): unknown {
  // 逐层核对响应封装，不检查 Issue 正文中的错误关键词。
  let payload = value;
  while (true) {
    const data = row(payload);
    assertSuccess(data);
    const next = data.data ?? data.result;
    if (next == null) return payload;
    payload = next;
  }
}
const listKeys = ["items", "list", "records"];
export function rows(value: unknown, ...keys: string[]): Row[] {
  const list = Array.isArray(value)
    ? value
    : [...keys, ...listKeys].map((k) => row(value)[k]).find(Array.isArray);
  if (!list) throw new Error("CodeHub 返回的列表格式无法识别。");
  return list.map(row);
}
export function user(value: unknown): CodehubUser | undefined {
  const u = row(row(value).user ?? value);
  const username = str(u.username) ?? str(u.login);
  const name = str(u.name);
  return username || name || count(u.id) !== undefined
    ? { id: count(u.id), username, name }
    : undefined;
}
export function project(value: unknown): CodehubProjectInfo | undefined {
  const p = row(row(value).project ?? value);
  return Object.keys(p).length
    ? {
        id: count(p.id),
        pathWithNamespace: str(p.path_with_namespace),
        developMode: str(p.develop_mode),
      }
    : undefined;
}
function webUrl(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url;
  } catch {
    return;
  }
}
export function request(
  value: unknown,
  host?: string,
): CodehubRequestDetail | null {
  const r = row(value);
  const iid = count(r.iid ?? r.number);
  if (!iid) return null;
  const url = webUrl(r.web_url);
  const path = url?.pathname
    .slice(1)
    .split(
      /\/(?:-\/)?(?:merge_requests|change_requests|code_reviews|merge-requests|mr|cr)\//i,
    );
  const projectPath =
    str(row(r.target_project).path_with_namespace) ??
    str(r.path_with_namespace) ??
    (path && path.length > 1 ? path[0] : undefined);
  const state =
    flag(r.merged) || flag(r.is_merged) || str(r.merged_at)
      ? "merged"
      : (str(r.state)?.trim().toLowerCase() ?? "");
  const title = str(r.title) ?? "#" + iid;
  const diff = row(r.diff_refs);
  return {
    iid,
    title,
    state,
    author: author(r.author),
    host,
    projectPath,
    webUrl: url?.href,
    sourceBranch: str(r.source_branch),
    targetBranch: str(r.target_branch),
    updatedAt: str(r.updated_at),
    createdAt: str(r.created_at),
    pipelineStatus:
      str(r.pipeline_status) ??
      str(row(r.pipeline_status).status) ??
      str(row(r.pipeline).status),
    notesCount: count(row(r.notes_count).notes_count ?? r.notes_count),
    approvedCount: count(r.approved_count),
    addedLines: count(r.added_lines ?? r.additions),
    removedLines: count(r.removed_lines ?? r.deletions),
    headSha:
      str(diff.head_sha) ??
      str(r.head_sha) ??
      str(r.sha) ??
      str(row(r.last_commit).id),
    baseSha: str(diff.base_sha) ?? str(r.base_sha),
    draft:
      state === "draft" ||
      [r.draft, r.is_draft, r.work_in_progress, r.wip].some(flag) ||
      /^\s*(?:\[(?:draft|wip|草稿)\]|(?:draft|wip|草稿)\s*[:：])/i.test(title),
    changedFiles: count(r.changed_files ?? r.changes_count),
    description: str(r.description) ?? "",
    isOpen: state === "open" || state === "opened",
  };
}
export function change(r: Row): CodehubFileChange {
  const diff = str(r.diff) ?? str(r.patch) ?? "";
  const oldPath = str(r.old_path) ?? str(r.path) ?? str(r.new_path) ?? "";
  const newPath = str(r.new_path) ?? str(r.path) ?? oldPath;
  return {
    oldPath,
    newPath,
    path: flag(r.deleted_file) ? oldPath : newPath,
    diff,
    isNew: flag(r.new_file ?? r.is_new),
    isDeleted: flag(r.deleted_file ?? r.is_deleted),
    isRenamed: flag(r.renamed_file ?? r.is_renamed),
    isBinary: flag(r.binary ?? r.is_binary),
    isTooLarge: flag(r.too_large ?? r.is_too_large ?? r.collapsed),
    addedLines:
      count(r.added_lines ?? r.additions) ??
      diff.match(/^\+(?!\+\+ )/gm)?.length ??
      0,
    removedLines:
      count(r.removed_lines ?? r.deletions) ??
      diff.match(/^-(?!-- )/gm)?.length ??
      0,
  };
}
const threadKeys = ["discussions", "threads", "reviews"];
function isBlank(value: unknown) {
  return value === null || (typeof value === "string" && !value.trim());
}

export function isEmptyReview(value: unknown) {
  if (isBlank(value)) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (!value || typeof value !== "object") return false;
  const data = row(value);
  if (!Object.keys(data).length) return true;
  const fields = [...threadKeys, ...listKeys, "data", "result"].filter((key) =>
    Object.hasOwn(data, key),
  );
  return (
    fields.every((key) => {
      const field = data[key];
      return isBlank(field) || (Array.isArray(field) && !field.length);
    }) &&
    (data.total === undefined ? fields.length > 0 : count(data.total) === 0)
  );
}

// 仅讨论查询允许空内容。其他列表仍须有数组，避免把异常响应误当成没有待办。
export function threads(value: unknown): CodehubThread[] {
  if (isEmptyReview(value)) return [];
  return rows(value, ...threadKeys).map(thread);
}

function lineRange(value: unknown) {
  const text = typeof value === "number" ? String(value) : str(value)?.trim();
  const match = text?.match(/^(\d+)(?:-(\d+))?$/);
  if (!match) return {};
  const startLine = count(match[1]);
  const line = count(match[2] ?? match[1]);
  if (!startLine || !line || startLine > line) return {};
  return startLine === line ? { line } : { startLine, line };
}

export function thread(t: Row, index: number): CodehubThread {
  const notes = Array.isArray(t.notes) ? t.notes.map(row) : [t];
  const first = notes[0] ?? {};
  const pos = row(t.position ?? first.position);
  const side =
    t.side === "old" || pos.side === "old" || (!pos.new_line && pos.old_line)
      ? "old"
      : "new";
  const discussion = t.discussion_id ?? t.id ?? first.discussion_id;
  const id = str(discussion) ?? String(count(discussion) ?? "unknown-" + index);
  const line =
    t.line ?? pos.line ?? (side === "old" ? pos.old_line : pos.new_line);
  return {
    id,
    resolved: flag(t.resolved ?? first.resolved),
    path:
      str(t.path) ??
      (side === "old" ? str(pos.old_path) : undefined) ??
      str(pos.new_path) ??
      str(pos.old_path) ??
      str(pos.path) ??
      str(first.path),
    ...lineRange(line),
    side,
    notes: notes.map((n, i) => ({
      id: str(n.id) ?? String(count(n.id) ?? id + "-" + i),
      body: str(n.body) ?? str(n.content) ?? "",
      author: author(n.author ?? n.user),
      createdAt: str(n.created_at),
      isSystem: flag(n.system ?? n.is_system),
    })),
  };
}
