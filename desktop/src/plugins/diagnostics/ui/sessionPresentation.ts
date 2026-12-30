import type {
  AcpConnectionDiagnostic,
  DiagnosticRecord,
  DiagnosticsSnapshot,
} from "../types.ts";

export type RuntimeRow = DiagnosticsSnapshot["data"]["runtime"][number];
type Session = AcpConnectionDiagnostic["sessions"][number];
const pathKey = (path: string) =>
  path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

// Runtime snapshots have no connection ID. Only attach a row when both
// session identity and workspace identify one unambiguous connection slot.
export function matchRuntime(
  connections: readonly AcpConnectionDiagnostic[],
  runtime: readonly RuntimeRow[],
) {
  const matched = new Map<Session, RuntimeRow[]>();
  const unmatched: RuntimeRow[] = [];
  for (const row of runtime) {
    const candidates =
      row.sessionId && row.workspacePath
        ? connections
            .flatMap((connection) => connection.sessions)
            .filter(
              (session) =>
                session.id === row.sessionId &&
                session.project &&
                pathKey(session.project.path) === pathKey(row.workspacePath!),
            )
        : [];
    if (candidates.length !== 1) unmatched.push(row);
    else
      matched.set(candidates[0]!, [
        ...(matched.get(candidates[0]!) ?? []),
        row,
      ]);
  }
  return { matched, unmatched };
}

export function runtimeStatus(row: RuntimeRow) {
  return (
    row.agentCrashed ||
    row.busyReason ||
    (Number(row.pendingApprovals) > 0 ? "等待审批" : row.busy ? "忙碌" : "空闲")
  );
}

export function sessionCatalog(
  snapshot: DiagnosticsSnapshot | null,
  records: Pick<DiagnosticRecord, "context">[],
) {
  const sessions = new Map<
    string,
    { title: string; project: string; connections: Set<string> }
  >();
  function remember(id: string, connection?: unknown) {
    const item = sessions.get(id) ?? {
      title: "",
      project: "",
      connections: new Set<string>(),
    };
    if (typeof connection === "string" && connection)
      item.connections.add(connection);
    sessions.set(id, item);
    return item;
  }
  for (const runtime of snapshot?.data.runtime ?? []) {
    if (!runtime.sessionId) continue;
    const item = remember(runtime.sessionId);
    item.project = runtime.workspacePath ?? "";
    if (typeof runtime.sessionTitle === "string")
      item.title = runtime.sessionTitle;
  }
  for (const connection of snapshot?.data.connections ?? []) {
    for (const session of connection.sessions) {
      remember(session.id, connection.id).project ||=
        session.project?.path ?? "";
    }
  }
  for (const { context } of records) {
    if (typeof context.sessionId === "string" && context.sessionId)
      remember(context.sessionId, context.connectionId);
  }
  return sessions;
}
