import type { Text } from "@codemirror/state";

export type EditorConfigFile = { directory: string; content: string };
export type Indentation = { tabSize: number; unit: string };
export type IndentOptions = {
  indent_style?: string;
  indent_size?: string;
  tab_width?: string;
};

// Glob matching uses reachable offsets, never compiling repository input as a regexp.
function matches(pattern: string, file: string) {
  const name = pattern.includes("/") ? file : file.split("/").at(-1)!;
  const tokens =
    pattern
      .replace(/^\//, "")
      .match(/\\.|[*][*]\/?|\{-?\d+\.\.-?\d+\}|\[!?[^\]]+\]|./gu) ?? [];
  // 每个嵌套分组只跟踪起止偏移，不展开选项组合或枚举数字区间。
  const groups: { start: Set<number>; ends: Set<number> }[] = [];
  let positions = new Set([0]);
  for (const token of tokens) {
    if (token === "{") {
      groups.push({ start: positions, ends: new Set() });
      continue;
    }
    const group = groups.at(-1);
    if (group && (token === "," || token === "}")) {
      for (const pos of positions) group.ends.add(pos);
      if (token === "}") groups.pop();
      positions = token === "," ? group.start : group.ends;
      continue;
    }
    const next = new Set<number>();
    if (token.startsWith("*")) {
      for (const start of positions) {
        next.add(start);
        for (let i = start; i < name.length; i++) {
          if (token === "*" && name[i] === "/") break;
          if (token === "**/" && name[i] !== "/") continue;
          if (next.has(i + 1)) break;
          next.add(i + 1);
        }
      }
    } else if (token.startsWith("{") && token.endsWith("}")) {
      const [left, right] = token.slice(1, -1).split("..").map(BigInt);
      if (left === undefined || right === undefined) return false;
      const min = left < right ? left : right;
      const max = left < right ? right : left;
      for (const i of positions) {
        const first = name[i] === "-" ? i + 1 : i;
        for (let j = first; j < name.length && /[0-9]/.test(name[j]!); j++) {
          const n = BigInt(name.slice(i, j + 1));
          if (n >= min && n <= max) next.add(j + 1);
        }
      }
    } else if (token.startsWith("[") && token.endsWith("]")) {
      const negate = token[1] === "!";
      const chars = token.slice(negate ? 2 : 1, -1).match(/.-.|./gu) ?? [];
      for (const i of positions) {
        const char = name[i];
        if (
          char &&
          char !== "/" &&
          chars.some((range) =>
            range.length === 3
              ? range[0]! <= char && char <= range[2]!
              : range === char,
          ) !== negate
        )
          next.add(i + 1);
      }
    } else {
      const part = token.replace(/^\\/, "");
      for (const i of positions)
        if (
          token === "?"
            ? i < name.length && name[i] !== "/"
            : name.startsWith(part, i)
        )
          next.add(i + part.length);
    }
    if (!next.size && !groups.length) return false;
    positions = next;
  }
  return !groups.length && positions.has(name.length);
}

export function editorOptions(
  relative: string,
  files: readonly EditorConfigFile[],
): IndentOptions {
  let options: IndentOptions = {};
  for (const { directory, content } of files) {
    if (directory && !relative.startsWith(directory + "/")) continue;
    const path = directory ? relative.slice(directory.length + 1) : relative;
    let applies: boolean | undefined;
    for (const raw of content.split(/\r\n?|\n/)) {
      const line = raw.trim();
      if (line.startsWith("[") && line.endsWith("]")) {
        applies = matches(line.slice(1, -1), path);
        continue;
      }
      const pair =
        /^(root|indent_style|indent_size|tab_width)\s*=\s*(\S+)$/i.exec(line);
      if (!pair) continue;
      const key = pair[1]!.toLowerCase() as keyof IndentOptions | "root";
      const value = pair[2]!.toLowerCase();
      if (key === "root") {
        if (applies === undefined && value === "true") options = {};
      } else if (applies) {
        if (value === "unset") delete options[key];
        else if (
          key === "indent_style"
            ? value === "space" || value === "tab"
            : (key === "indent_size" && value === "tab") ||
              (/^[1-9]\d*$/.test(value) && Number(value) <= 16)
        )
          options[key] = value;
      }
    }
  }
  return options;
}

export function inferIndent(doc: Text) {
  let tabs = 0,
    spaces = 0,
    previous = 0;
  const counts = new Map<number, number>();
  for (const line of doc.iterLines()) {
    const depth = line.search(/\S/);
    if (depth < 0) continue;
    if (line.startsWith("\t")) {
      tabs++;
      previous = 0;
      continue;
    }
    if (depth > 0) spaces++;
    const step = depth - previous;
    if (step > 0 && step <= 16) counts.set(step, (counts.get(step) ?? 0) + 1);
    previous = depth;
  }
  return {
    tabs: tabs > spaces,
    size: [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0],
  };
}

export function indentation(
  options: IndentOptions,
  inferred: ReturnType<typeof inferIndent>,
  fallback: number,
): Indentation {
  const tabs = options.indent_style
    ? options.indent_style === "tab"
    : inferred.tabs;
  const size = Number(options.indent_size) || undefined;
  const tabSize = Number(options.tab_width) || size || fallback;
  const spaces =
    options.indent_size === "tab"
      ? tabSize
      : (size ?? inferred.size ?? fallback);
  return { tabSize, unit: tabs ? "\t" : " ".repeat(spaces) };
}
