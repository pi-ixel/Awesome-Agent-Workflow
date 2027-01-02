/** 已知的项目：给 Agent 用名称或路径指明。 */
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type { ProjectWorkspace } from "../../project/service.ts";

export interface KnownProject {
  readonly path: string;
  readonly name: string;
}

/** 用户打开过的项目：正开着的、置顶的和最近的，不含 Supervisor 自己的目录。 */
export function createProjectList(deps: {
  readonly workspace: ProjectWorkspace["workspace"];
  readonly home: () => string | null;
  /** 用户不让它看的。 */
  readonly excluded: () => readonly string[];
}) {
  const all = (): readonly KnownProject[] => {
    const {
      activePath,
      selectedPath,
      pinnedPaths,
      recentWorkspaces,
      projectFolders,
    } = deps.workspace.getState();
    const home = deps.home();
    const paths = [
      activePath,
      selectedPath,
      ...pinnedPaths,
      ...recentWorkspaces.map(({ path }) => path),
    ].filter(
      (path): path is string =>
        Boolean(path) && (!home || pathKey(path!) !== pathKey(home)),
    );
    return [
      ...new Map(paths.map((path) => [pathKey(path), path])).values(),
    ].map((path) => ({
      path,
      name: projectFolders?.[pathKey(path)]?.name || basenameOf(path),
    }));
  };
  const readable = () => {
    const excluded = new Set(deps.excluded().map(pathKey));
    return all().filter(({ path }) => !excluded.has(pathKey(path)));
  };
  /** 这个位置在他让看的项目里；里外套着他不让看的项目时不算。 */
  const canLook = (path: string) =>
    readable().some((item) => insidePath(item.path, path)) &&
    !deps
      .excluded()
      .some((item) => insidePath(item, path) || insidePath(path, item));
  return {
    readable,
    canLook,
    nameOf: (path: string) =>
      all().find((item) => pathKey(item.path) === pathKey(path))?.name,
    find: (input: string) => resolveProject(input, readable()),
  };
}

export const projectsText = (known: readonly KnownProject[]): string =>
  known.map(({ name, path }) => `- ${name}：${path}`).join("\n") ||
  "应用里还没有项目。";

/** 认不出时报错并列出有哪些；明确写 none 或留空时为空。 */
export function resolveProject(
  input: string,
  known: readonly KnownProject[],
): string | null {
  if (!input || input.toLowerCase() === "none") return null;
  const byPath = known.find((item) => pathKey(item.path) === pathKey(input));
  if (byPath) return byPath.path;
  const byName = known.filter(
    (item) => item.name.toLowerCase() === input.toLowerCase(),
  );
  if (byName.length === 1) return byName[0]!.path;
  const list = known.map((item) => `${item.name}（${item.path}）`).join("、");
  throw new Error(
    byName.length
      ? `有多个项目叫「${input}」，请传完整路径：${byName.map(({ path }) => path).join("、")}`
      : `没有找到项目「${input}」。已知项目：${list || "（无）"}`,
  );
}
