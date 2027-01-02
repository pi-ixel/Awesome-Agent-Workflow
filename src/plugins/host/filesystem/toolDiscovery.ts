import {
  joinPath,
  normalizePath,
  pathKey,
} from "../../../shared/panelPaths.ts";
import type { DocumentFileHost, FileEntry } from "./types.ts";

export type EditorTool =
  "jdk" | "maven" | "node" | "cargo" | "rustfmt" | "prettier";
export type ToolDiscovery =
  | {
      readonly status: "candidate";
      readonly tool: EditorTool;
      readonly entry: string;
    }
  | {
      readonly status: "missing" | "incomplete" | "unsafe";
      readonly tool: EditorTool;
    };

const binaries = {
  jdk: ["javac", "java"],
  maven: ["mvn"],
  node: ["node"],
  cargo: ["cargo"],
  rustfmt: ["rustfmt"],
  prettier: ["prettier"],
} as const;

export function isLocalPath(path: string) {
  const raw = path.replaceAll("\\", "/");
  return (
    !path.startsWith("\\") &&
    /^(?:[a-z]:\/|\/(?!\/))/i.test(raw) &&
    raw === normalizePath(raw) &&
    !raw.includes("\0") &&
    !(
      /^[a-z]:/i.test(raw) &&
      raw
        .split("/")
        .some((part) =>
          /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i.test(
            part.split(".")[0]!.trimEnd(),
          ),
        )
    ) &&
    !raw.split("/").some((part) => part.endsWith(".") || part.endsWith(" ")) &&
    !raw.replace(/^[a-z]:/i, "").includes(":")
  );
}

// 只接受目录选择器返回的本地安装目录或其 bin。仅读取文件类型和规范身份，
// 不运行版本命令、不搜索 PATH、不打开安装目录中的用户设置或项目脚本。
export async function inspectToolDirectory(
  tool: EditorTool,
  selected: string,
  files: Pick<DocumentFileHost, "stat" | "directory">,
): Promise<ToolDiscovery> {
  if (!isLocalPath(selected) || !Object.hasOwn(binaries, tool))
    return { status: "unsafe", tool };
  const windows = /^[a-z]:/i.test(selected);
  const extension = !windows
    ? ""
    : tool === "maven" || tool === "prettier"
      ? ".cmd"
      : ".exe";
  const names = binaries[tool].map((base) => base + extension);
  const same = (file: FileEntry, expected: string) =>
    file.symlink === false &&
    isLocalPath(file.path) &&
    pathKey(file.path) === pathKey(expected);
  const matches = (file: FileEntry, name: string) =>
    windows ? file.name.toLowerCase() === name : file.name === name;

  let root = selected;
  let partial = false;
  for (let level = 0; level < 2; level++) {
    const folder = await files.stat(root);
    if (!same(folder, root) || folder.directory !== true)
      return { status: "unsafe", tool };
    const { entries, truncated } = await files.directory(root);
    const found: FileEntry[] = [];
    for (const name of names) {
      const candidates = entries.filter((file) => matches(file, name));
      const entry = candidates[0];
      if (!entry) continue;
      if (
        candidates.length !== 1 ||
        entry.directory !== false ||
        !same(entry, joinPath(root, name))
      )
        return { status: "unsafe", tool };
      found.push(entry);
    }
    if (found[0] && found.length === names.length) {
      return { status: "candidate", tool, entry: found[0].path };
    }
    partial ||= truncated || found.length > 0;
    if (level === 1) break;
    const children = entries.filter((file) => matches(file, "bin"));
    const bin = children[0];
    if (!bin) break;
    if (
      children.length !== 1 ||
      bin.directory !== true ||
      !same(bin, joinPath(root, "bin"))
    )
      return { status: "unsafe", tool };
    root = bin.path;
  }
  return { status: partial ? "incomplete" : "missing", tool };
}
