/** 审批弹窗里的工具输入：给人看的完整参数。字符串原样（不转义、保留换行），对象逐项分行。 */
const MAX_CHARS = 8000;

function lines(value: unknown, indent: string): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string")
    return value.split(/\r?\n/).map((line) => indent + line);
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return [indent + String(value)];
  if (typeof value !== "object") return [];
  if (Array.isArray(value))
    return value.flatMap((entry) => {
      const [first = "", ...rest] = lines(entry, `${indent}  `);
      return [`${indent}- ${first.trimStart()}`, ...rest];
    });
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, entry]) => {
      if (entry === null || entry === undefined) return [];
      const nested = lines(entry, `${indent}  `);
      if (nested.length === 0) return [];
      const isScalar =
        typeof entry !== "object" &&
        !(typeof entry === "string" && entry.includes("\n"));
      return isScalar
        ? [`${indent}${key}: ${nested[0]!.trimStart()}`]
        : [`${indent}${key}:`, ...nested];
    },
  );
}

export function formatToolInput(rawInput: unknown): string {
  const text = lines(rawInput, "").join("\n").trim();
  return text.length > MAX_CHARS
    ? `${text.slice(0, MAX_CHARS)}\n…（后面还有，已省略）`
    : text;
}

/** ACP 标准工具类型的中文名；没有具体工具名时显示它。 */
const TOOL_KIND_NAMES: Readonly<Record<string, string>> = {
  read: "读取",
  edit: "修改文件",
  delete: "删除",
  move: "移动",
  search: "搜索",
  execute: "执行命令",
  think: "思考",
  fetch: "联网获取",
  switch_mode: "切换模式",
  other: "其他工具",
};

export function toolKindName(kind: string): string {
  return TOOL_KIND_NAMES[kind] ?? kind;
}
