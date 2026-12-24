/** 已知的项目：给 Agent 用名称或路径指明。 */
import { pathKey } from "../../../shared/panelPaths.ts";

export interface KnownProject {
  readonly path: string;
  readonly name: string;
}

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
