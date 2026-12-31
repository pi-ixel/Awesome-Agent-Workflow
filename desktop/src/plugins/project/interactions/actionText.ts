/** 一次工具调用要做什么，用一句话说清：命令写内容，改文件写文件名。 */
import { isAbsolutePath } from "../../../shared/panelPaths.ts";
import { toolKindName } from "./toolInputText.ts";

export interface ToolAction {
  readonly title: string;
  readonly toolKind: string | null;
  readonly rawInput: unknown;
  readonly edit?: unknown;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fileName = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** 命令解释器和切目录只是外壳，去掉后才是要运行的内容。 */
const bareCommand = (command: string) =>
  (
    /^\s*"?[^"\s]*(?:powershell|pwsh|cmd|bash|sh)(?:\.exe)?"?\s+(?:-\w+\s+)*?(?:-Command|-lc|-c|\/c)\s+([\s\S]+)$/i
      .exec(command)?.[1]
      ?.trim()
      .replace(/^(["'])([\s\S]*)\1$/, "$2") ?? command
  ).replace(
    /^\s*(?:cd|Set-Location)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i,
    "",
  );

function filesOf({ edit, rawInput }: ToolAction): readonly string[] {
  const input = isRecord(rawInput) ? rawInput : {};
  const changes = Array.isArray(input.changes) ? input.changes : [];
  const paths = [
    ...(isRecord(edit) ? [edit.path] : []),
    ...changes.map((change) => (isRecord(change) ? change.path : undefined)),
    input.file_path,
    input.filePath,
    input.path,
  ].filter((path): path is string => typeof path === "string" && path !== "");
  return [...new Set(paths.map(fileName))];
}

/** 要运行的命令，写成一行；不是运行命令时为空。 */
export function commandOf({ rawInput }: Pick<ToolAction, "rawInput">): string {
  const input = isRecord(rawInput) ? rawInput : {};
  const command = [input.command, input.cmd]
    .map((value) => (Array.isArray(value) ? value.join(" ") : value))
    .find(
      (value): value is string =>
        typeof value === "string" && value.trim() !== "",
    );
  return command ? bareCommand(command).trim().replace(/\s+/g, " ") : "";
}

export function actionText(item: ToolAction): string {
  const command = commandOf(item);
  if (command) return `运行 ${command}`;
  const files = filesOf(item);
  if (files.length && item.toolKind !== "read" && item.toolKind !== "search")
    return `${item.toolKind === "delete" ? "删除" : "修改"} ${files.slice(0, 3).join("、")}${files.length > 3 ? ` 等 ${files.length} 个文件` : ""}`;
  const title = item.title.trim();
  // 标题只写了一个位置的，是要用到工作目录以外的文件。
  if (item.toolKind !== "execute" && isAbsolutePath(title))
    return `访问 ${title}`;
  return title || toolKindName(item.toolKind ?? "other");
}
