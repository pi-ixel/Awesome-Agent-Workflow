import { pathKey } from "../../../shared/panelPaths.ts";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { SdkTransport } from "./transport.ts";

/** 旧 ACP 会话有时用 default 表示没有原生绑定，不能用它拼工作区接口路径。 */
export function nativeWorkspaceId(value: unknown) {
  const id = asString(value)?.trim();
  return id && id !== "default" ? id : null;
}

// 其他项目的切换预检只读。正式会话的工作区解析与创建统一由 Rust 校验。
export async function verifyWorkspace(
  transport: SdkTransport,
  directory: string,
  additional: readonly string[],
  workspace: unknown,
) {
  const expected = new Set(additional.map(pathKey));
  if (expected.size !== additional.length || expected.has(pathKey(directory)))
    throw new Error("关联目录重复，请检查项目范围");
  const workspaceId = nativeWorkspaceId(workspace);
  if (!workspaceId) {
    if (
      additional.length ||
      (workspace != null && typeof workspace !== "string")
    )
      throw new Error("原会话没有可核实的工作区，已保留历史和草稿");
    return;
  }
  const info = asRecord(
    await transport.request("workspaces.get", { workspaceId }),
  );
  const id = asString(info?.id);
  const roots =
    info?.additional_roots === undefined ? [] : info.additional_roots;
  if (
    !id ||
    id !== workspaceId ||
    pathKey(asString(info?.cwd) ?? "") !== pathKey(directory) ||
    (info?.directory != null &&
      pathKey(asString(info.directory) ?? "") !== pathKey(directory)) ||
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
