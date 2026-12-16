import { pathKey } from "../../../shared/panelPaths.ts";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { SdkTransport } from "./transport.ts";

export async function verifyWorkspace(
  transport: SdkTransport,
  directory: string,
  additional: readonly string[],
  workspace: unknown,
  create = false,
) {
  const expected = new Set(additional.map(pathKey));
  if (expected.size !== additional.length || expected.has(pathKey(directory)))
    throw new Error("关联目录重复，请检查项目范围");
  const workspaceId = asString(workspace)?.trim();
  if (!create && !workspaceId) {
    if (
      additional.length ||
      (workspace != null && typeof workspace !== "string")
    )
      throw new Error("原会话没有可核实的工作区，已保留历史和草稿");
    return;
  }
  const info = asRecord(
    await (create
      ? transport.request("workspaces.create", {
          cwd: directory,
          additional_roots: additional,
          permission_policy: { mode: "default" },
        })
      : transport.request("workspaces.get", { workspaceId })),
  );
  const id = asString(info?.id);
  const roots = info?.additional_roots ?? [];
  if (
    !id ||
    (!create && id !== workspaceId) ||
    pathKey(asString(info?.cwd) ?? "") !== pathKey(directory) ||
    !Array.isArray(roots) ||
    roots.length !== expected.size ||
    !roots.every(
      (root: unknown) =>
        typeof root === "string" && expected.delete(pathKey(root)),
    ) ||
    expected.size
  )
    throw new Error("CodeAgent 工作区目录与当前项目不一致，已保留原会话和草稿");
  return id;
}
