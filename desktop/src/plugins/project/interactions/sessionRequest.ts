/** 会话停下来等用户的那件事，用一句话说清：不打开会话也知道它要做什么。 */
import type { SessionRequest } from "../service.ts";
import { toolKindName } from "./toolInputText.ts";
import type { PendingItem, PendingPermission } from "./types.ts";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fileName = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** 命令解释器只是外壳，去掉后才是要运行的内容。 */
const bareCommand = (command: string) =>
  /^\s*"?[^"\s]*(?:powershell|pwsh|cmd|bash|sh)(?:\.exe)?"?\s+(?:-\w+\s+)*?(?:-Command|-lc|-c|\/c)\s+([\s\S]+)$/i
    .exec(command)?.[1]
    ?.trim()
    .replace(/^(["'])([\s\S]*)\1$/, "$2") ?? command;

function filesOf({ edit, rawInput }: PendingPermission): readonly string[] {
  const input = isRecord(rawInput) ? rawInput : {};
  const changes = Array.isArray(input.changes) ? input.changes : [];
  const paths = [
    ...(isRecord(edit) ? [edit.path] : []),
    ...changes.map((change) => (isRecord(change) ? change.path : undefined)),
    input.file_path,
    input.path,
  ].filter((path): path is string => typeof path === "string" && path !== "");
  return [...new Set(paths.map(fileName))];
}

function permissionText(item: PendingPermission): string {
  const input = isRecord(item.rawInput) ? item.rawInput : {};
  const command = [input.command, input.cmd].find(
    (value): value is string =>
      typeof value === "string" && value.trim() !== "",
  );
  if (command) return `运行 ${bareCommand(command).replace(/\s+/g, " ")}`;
  const files = filesOf(item);
  if (files.length && item.toolKind !== "read")
    return `${item.toolKind === "delete" ? "删除" : "修改"} ${files.slice(0, 3).join("、")}${files.length > 3 ? ` 等 ${files.length} 个文件` : ""}`;
  return item.title.trim() || toolKindName(item.toolKind ?? "other");
}

export function describeRequest(item: PendingItem): SessionRequest {
  return item.kind === "permission"
    ? { id: item.id, kind: "permission", text: permissionText(item) }
    : {
        id: item.id,
        kind: "questions",
        text: item.questions[0]?.question ?? item.inboxTitle,
      };
}
