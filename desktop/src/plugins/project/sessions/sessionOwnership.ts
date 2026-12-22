import { pathKey } from "../../../shared/panelPaths.ts";

export interface SessionOwnershipDeps {
  readonly isOwnershipUncertain: (
    project: string,
    agent: string,
    id: string,
  ) => boolean;
  readonly isModelProbe: (
    project: string,
    agent: string,
    id: string,
  ) => boolean;
  /** AAW 已登记的归属项目；没登记时为空。 */
  readonly ownerOf: (
    project: string,
    agent: string,
    id: string,
  ) => string | null | undefined;
  /** 多目录项目的关联目录。 */
  readonly relatedPaths: (project: string) => readonly string[];
  /** 项目所在的主目录（子目录项目返回它的仓库根）。 */
  readonly projectFolderPath: (project: string) => string;
  /** 旧版多目录会话在主目录下留的关联记录；读不出时抛错。 */
  readonly hasRelatedRecord: (
    root: string,
    agent: string,
    id: string,
  ) => boolean;
  readonly knownWorkspaces: () => readonly string[];
}

/**
 * 一条会话归不归这个项目：先看 AAW 的登记，再看旧版多目录记录，最后按目录推断。
 * `verifiedCwd` 是外部历史里读到的会话工作目录：还没在 AAW 登记的外部会话，
 * 只有工作目录就是本项目（或它的关联目录、主目录）时才算本项目的。
 */
export function createSessionOwnership(deps: SessionOwnershipDeps) {
  return function isProjectSession(
    workspace: string,
    agent: string,
    id: string,
    verifiedCwd?: string,
  ): boolean {
    if (deps.isOwnershipUncertain(workspace, agent, id)) return false;
    if (deps.isModelProbe(workspace, agent, id)) return false;
    const knownOwner = deps.ownerOf(workspace, agent, id);
    if (knownOwner) return pathKey(knownOwner) === pathKey(workspace);
    const root = deps.projectFolderPath(workspace);
    if (
      pathKey(root) !== pathKey(workspace) ||
      deps.relatedPaths(root).length
    ) {
      try {
        if (deps.hasRelatedRecord(root, agent, id))
          return pathKey(root) === pathKey(workspace);
      } catch {
        return false;
      }
    }
    const related = deps.relatedPaths(workspace);
    const cwdKey = verifiedCwd ? pathKey(verifiedCwd) : undefined;
    if (related.length !== 0)
      return (
        cwdKey !== undefined &&
        (cwdKey === pathKey(workspace) ||
          related.some((path) => pathKey(path) === cwdKey))
      );
    if (
      cwdKey !== undefined &&
      cwdKey !== pathKey(workspace) &&
      cwdKey !== pathKey(root)
    )
      return false;
    if (pathKey(root) !== pathKey(workspace)) return true;
    const projects = deps.knownWorkspaces();
    return (
      projects.some((path) => pathKey(path) === pathKey(workspace)) ||
      !projects.some(
        (path) => pathKey(deps.projectFolderPath(path)) === pathKey(root),
      )
    );
  };
}
