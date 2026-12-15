import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { SdkTransport } from "./transport.ts";

export type InventoryKind = "skills" | "tools";

/** 工作区返回分页，目录技能可由 skill.list 提供。整份读取完成后才发布。 */
export async function workspaceNames(
  transport: SdkTransport,
  directory: string,
  workspaceId: string | null,
  kind: InventoryKind,
  validate: () => void,
) {
  if (!workspaceId && kind === "tools")
    throw new Error("当前会话缺少可核验的工作区");
  const names = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const result = workspaceId
      ? await transport.request("workspaces." + kind, {
          workspaceId,
          ...(cursor && { cursor }),
        })
      : await transport.request("skill.list", { directory });
    validate();
    const page = asRecord(result);
    const rows = Array.isArray(result) ? result : (page?.data ?? page?.[kind]);
    if (!Array.isArray(rows)) throw new Error("运行清单格式无效");
    for (const row of rows) {
      const name =
        asString(row) ??
        asString(asRecord(row)?.name) ??
        asString(asRecord(row)?.id);
      if (!name?.trim()) throw new Error("运行清单缺少名称");
      names.add(name);
    }
    const next = page?.next_cursor;
    if (next == null) break;
    if (
      !workspaceId ||
      typeof next !== "string" ||
      !next.trim() ||
      seen.has(next)
    )
      throw new Error("运行清单分页游标无效，未能完整读取");
    seen.add(next);
    cursor = next;
  } while (cursor);
  return [...names];
}
