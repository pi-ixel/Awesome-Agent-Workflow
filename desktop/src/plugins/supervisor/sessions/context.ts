import { pathKey } from "../../../shared/panelPaths.ts";
import type { HostStorage } from "../../host/types.ts";

/** 会话上次上报的上下文占用；Agent 没报过时为空。 */
export async function readSessionContext(
  storage: HostStorage,
  session: {
    readonly workspace: string;
    readonly agent: string;
    readonly session: string;
  },
): Promise<{ readonly capacity: number; readonly used: number | null } | null> {
  const { managed } = storage;
  if (!managed?.available()) return null;
  // 写入时用的是归一化后的路径，照原样查不到。
  return managed.request("usage_context_read", {
    ...session,
    workspace: pathKey(session.workspace),
  });
}
