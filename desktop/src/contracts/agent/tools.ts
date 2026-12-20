import type { ToolKind } from "./session.ts";

export function parseToolKind(value: unknown): ToolKind | undefined {
  const kinds: readonly ToolKind[] = [
    "read",
    "edit",
    "delete",
    "move",
    "search",
    "execute",
    "think",
    "fetch",
    "switch_mode",
    "other",
  ];
  return kinds.find((kind) => kind === value);
}

/** 常见内置工具名。仅供明确采用这套名称的适配器补齐缺失类别。 */
export const builtinToolKinds: ReadonlyMap<string, ToolKind> = new Map([
  ["PowerShell", "execute"],
  ["WebSearch", "fetch"],
  ["Bash", "execute"],
  ["Read", "read"],
  ["Glob", "search"],
  ["Grep", "search"],
  ["Edit", "edit"],
  ["Write", "edit"],
  ["MultiEdit", "edit"],
  ["WebFetch", "fetch"],
]);
