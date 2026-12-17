import type { SessionInfo } from "../../../contracts/agent/session.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { asNumber, asRecord, asString } from "../../../shared/valueGuards.ts";
import { readHistory, rows, updatedAt } from "./sessionMessages.ts";
import type { SdkTransport } from "./transport.ts";
import { nativeWorkspaceId } from "./workspace.ts";

type Data = Readonly<Record<string, unknown>>;

/** SSE 只知道原始消息 ID。服务合并了回复时，分支必须使用当前历史页的消息 ID。 */
export async function forkCursor(
  transport: SdkTransport,
  directory: string,
  sessionID: string,
  cursor: string,
  isCurrent: () => boolean,
) {
  const { entries } = await readHistory(
    transport,
    directory,
    sessionID,
    isCurrent,
  );
  const matches = entries.flatMap((entry) => {
    const info = asRecord(entry.info);
    const id = asString(info?.id);
    if (
      !id ||
      info?.role !== "assistant" ||
      info.error ||
      (!info.finish && asNumber(asRecord(info.time)?.completed) === null)
    )
      return [];
    const text = rows(entry.parts).filter(
      (part) => part.type === "text" && !part.ignored && !part.synthetic,
    );
    return cursor === id || cursor === text.at(-1)?.messageID ? [id] : [];
  });
  const id = matches[0];
  if (!cursor.trim() || matches.length !== 1 || !id)
    throw new Error("无法核实这条已完成回复的分支位置，请刷新历史后重试。");
  return id;
}

function sameDirectory(entry: Data, directory: string) {
  const cwd = asString(entry.directory);
  return !!cwd && pathKey(cwd) === pathKey(directory);
}

export function sessionChildren(
  raw: unknown,
  sessionID: string,
  directory: string,
  workspaceId: string | null,
) {
  const result = new Map<string, Data>();
  for (const entry of rows(raw)) {
    const id = asString(entry.id);
    if (
      id?.trim() &&
      id !== sessionID &&
      entry.parentID === sessionID &&
      sameDirectory(entry, directory) &&
      nativeWorkspaceId(entry.workspaceID) === nativeWorkspaceId(workspaceId)
    )
      result.set(id, entry);
  }
  return [...result.values()];
}

/** 普通刷新只读一次项目清单。回执丢失时才额外查询对应父会话，不能按标题或时间认领。 */
export async function projectHistory(
  transport: SdkTransport,
  directory: string,
  records: Data[],
  review: readonly string[] = [],
) {
  const all = new Map<string, Data>();
  const conflicts = new Set<string>();
  let incomplete = records.length >= 1000;
  function include(entry: Data) {
    const id = asString(entry.id);
    if (!id?.trim() || !sameDirectory(entry, directory) || conflicts.has(id))
      return;
    const previous = all.get(id);
    if (
      previous &&
      ((previous.parentID ?? null) !== (entry.parentID ?? null) ||
        nativeWorkspaceId(previous.workspaceID) !==
          nativeWorkspaceId(entry.workspaceID))
    ) {
      incomplete = true;
      conflicts.add(id);
      all.delete(id);
      return;
    }
    all.set(id, entry);
  }
  for (const entry of records) include(entry);
  for (const sessionID of new Set(review)) {
    if (conflicts.has(sessionID)) continue;
    try {
      const params = { directory, sessionID };
      const parent =
        all.get(sessionID) ??
        asRecord(await transport.request("session.get", params));
      if (
        !parent ||
        parent.id !== sessionID ||
        !sameDirectory(parent, directory)
      )
        throw new Error("无法核实原会话归属");
      all.set(sessionID, parent);
      const raw = await transport.request("session.children", params);
      for (const entry of sessionChildren(
        raw,
        sessionID,
        directory,
        asString(parent.workspaceID),
      )) {
        include(entry);
      }
    } catch {
      incomplete = true;
    }
  }
  const children = new Map<string, SessionInfo[]>();
  const sessions: SessionInfo[] = [];
  for (const [sessionId, entry] of all) {
    const parentId = asString(entry.parentID);
    const parent = parentId && all.get(parentId);
    if (
      entry.parentID != null &&
      (!parent ||
        sessionId === parentId ||
        nativeWorkspaceId(parent.workspaceID) !==
          nativeWorkspaceId(entry.workspaceID))
    )
      continue;
    const list = parentId ? (children.get(parentId) ?? []) : sessions;
    if (parentId) children.set(parentId, list);
    const nested = children.get(sessionId) ?? [];
    children.set(sessionId, nested);
    list.push({
      sessionId,
      cwd: directory,
      title: asString(entry.title),
      updatedAt: updatedAt(entry),
      children: nested,
    });
  }
  return { sessions, incomplete };
}
