import { sessionAgentId } from "../sessions/sessionDeletion.ts";
import { pathKey } from "../../../shared/panelPaths.ts";

const PREFIX = "aaw-desktop/draft/";

/** 会话未建立时占用的 scope 档位（拼接进 key，不与真实 sessionId 冲突）。 */
export const NEW_SESSION_DRAFT_SCOPE = "__new__";

/** 兼容旧版按 Agent 保存的新会话草稿，仅用于一次性迁移。 */
export function legacyNewDraftScopeKey(
  workspacePath: string,
  agentKey: string,
): string {
  return `${PREFIX}v2/${encodeURIComponent(agentKey)}/${encodeURIComponent(workspacePath)}/__new__`;
}

export function draftScopeKey(
  workspacePath: string,
  sessionId: string | null,
  agentKey?: string,
): string {
  const session = sessionId === null ? NEW_SESSION_DRAFT_SCOPE : sessionId;
  if (agentKey !== undefined && sessionId === null) {
    const agent = sessionAgentId(agentKey) ?? agentKey;
    return `${PREFIX}v3/${encodeURIComponent(agent)}/${encodeURIComponent(pathKey(workspacePath))}/__new__`;
  }
  if (agentKey !== undefined && sessionId !== null)
    return `${PREFIX}v2/${encodeURIComponent(agentKey)}/${encodeURIComponent(workspacePath)}/${encodeURIComponent(sessionId)}`;
  return `${PREFIX}${encodeURIComponent(workspacePath)}/${session}`;
}

/** 输入框的草稿存在哪：平时跟着会话；owner 是背后会换会话的一个对话，草稿跟着它。 */
export function composerScopeKey(
  workspacePath: string,
  sessionId: string | null,
  agentKey: string | undefined,
  owner: string | undefined,
): string {
  return owner === undefined
    ? draftScopeKey(workspacePath, sessionId, agentKey)
    : draftScopeKey(pathKey(workspacePath), owner);
}
