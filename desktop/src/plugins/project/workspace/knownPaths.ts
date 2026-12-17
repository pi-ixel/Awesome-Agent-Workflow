import { pathKey } from "../../../shared/panelPaths.ts";

/** 是不是插件登记的私有工作区（不是用户的项目）。 */
export function isPrivateWorkspace(
  workspace: { readonly privatePaths?: readonly string[] },
  path: string | null | undefined,
): boolean {
  if (!path) return false;
  const key = pathKey(path);
  return (workspace.privatePaths ?? []).some((item) => pathKey(item) === key);
}

/** 启动动画和后台查询使用同一批项目路径；私有工作区不算项目。 */
export function knownWorkspacePaths(workspace: {
  selectedPath: string | null;
  activePath: string | null;
  pinnedPaths: readonly string[];
  recentWorkspaces: readonly { path: string }[];
  privatePaths?: readonly string[];
}): string[] {
  const paths = new Map<string, string>();
  for (const path of [
    workspace.selectedPath,
    workspace.activePath,
    ...workspace.pinnedPaths,
    ...workspace.recentWorkspaces.map((entry) => entry.path),
  ]) {
    if (
      path?.trim() &&
      !paths.has(pathKey(path)) &&
      !isPrivateWorkspace(workspace, path)
    )
      paths.set(pathKey(path), path);
  }
  return [...paths.values()];
}
