import { pathKey } from "./panelPaths.ts";
import { basenameOf, formatWorkspacePathLabel } from "./workspaceText.ts";

interface WorkspacePaths {
  readonly activePath: string | null;
  readonly selectedPath: string | null;
  readonly pinnedPaths: readonly string[];
  readonly recentWorkspaces: readonly { readonly path: string }[];
  readonly privatePaths?: readonly string[];
  readonly projectFolders?: Readonly<Record<string, { readonly name: string }>>;
}

/** 选项目时列出的项目（当前、置顶、最近）和显示名；各处选项目共用。 */
export function listProjects(workspace: WorkspacePaths | undefined) {
  const hidden = new Set(workspace?.privatePaths?.map(pathKey));
  const unique = (paths: readonly (string | null | undefined)[]) => [
    ...new Map(
      paths
        .filter((path): path is string => Boolean(path))
        .map((path) => [pathKey(path), path]),
    ).values(),
  ];
  const paths = unique([
    workspace?.activePath,
    workspace?.selectedPath,
    ...(workspace?.pinnedPaths ?? []),
    ...(workspace?.recentWorkspaces.map((entry) => entry.path) ?? []),
  ]).filter((path) => !hidden.has(pathKey(path)));
  const name = (path: string) =>
    workspace?.projectFolders?.[pathKey(path)]?.name || basenameOf(path);
  /** 当前这个不在已知项目里时也列出来；重名的带上所在位置。 */
  const options = (current?: string | null) => {
    const shown = unique([...paths, current]);
    const names = shown.map(name);
    return shown.map((path, index) => {
      const label = names[index]!;
      const isRepeated = names.indexOf(label) !== names.lastIndexOf(label);
      return {
        value: path,
        label: isRepeated
          ? `${label}（${formatWorkspacePathLabel(path)}）`
          : label,
      };
    });
  };
  return { paths, name, options };
}
