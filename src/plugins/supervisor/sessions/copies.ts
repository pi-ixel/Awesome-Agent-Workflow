/** 提问用的临时副本（有的 Agent 删不掉）：记下来一直不显示。 */
import type { HostStorage } from "../../host/types.ts";
import type { ProjectSessions } from "../../project/service.ts";

const storageKey = "aaw-desktop/supervisor-copies.v1";

interface SessionCopy {
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly sessionId: string;
}

function parse(raw: string | null): readonly SessionCopy[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item: unknown): item is SessionCopy =>
        typeof item === "object" &&
        item !== null &&
        ["workspacePath", "agentKey", "sessionId"].every(
          (key) => typeof (item as Record<string, unknown>)[key] === "string",
        ),
    );
  } catch {
    return [];
  }
}

export function createSessionCopies(
  storage: Pick<HostStorage, "getItem" | "setItem">,
  sessions: Pick<ProjectSessions, "excludeSessionsFromCatalog">,
) {
  const copies = new Map(
    parse(storage.getItem(storageKey)).map((copy) => [copy.sessionId, copy]),
  );
  if (copies.size) sessions.excludeSessionsFromCatalog([...copies.values()]);
  const save = () =>
    storage.setItem(storageKey, JSON.stringify([...copies.values()]));
  return {
    ids: () => [...copies.keys()],
    add: (copy: SessionCopy) => {
      copies.set(copy.sessionId, copy);
      save();
    },
    remove: ({ sessionId }: SessionCopy) => {
      copies.delete(sessionId);
      save();
    },
  };
}
