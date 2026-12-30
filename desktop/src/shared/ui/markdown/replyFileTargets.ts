import {
  isAbsolutePath,
  isRemoteProjectPath,
  resolveFileReference,
  resolveRelativeFileReference,
  type FileReference,
} from "../../panelPaths.ts";

export const replyFileTargetPrefix = "/__aaw_reply_file__/";
export const bareReplyFileTargetPrefix = replyFileTargetPrefix + "text/";
const fileUrl = /^file:\/\//i;
const drivePath = /^[a-z]:[/\\]/i;
const scheme = /^[a-z][\w+.-]*:/i;
const lineSuffix = /(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/;
const invisibleOrUnsafe = /[\p{Cc}\x60|<>*?]/u;
const loneSymbol = /^(?:[\\/]+|\.\.?[/\\]*)$/;
const pathToken =
  /"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|‘[^’\r\n]+’|[^\s"'“”‘’(){}[\]<>,=;!?，。；：！？、]+/gu;
const unsubstituted = new Set(["a", "code", "pre", "script", "style", "math"]);

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

export function decodeReplyTarget(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function isFileTarget(path: string): boolean {
  return (
    fileUrl.test(path) ||
    drivePath.test(path) ||
    !scheme.test(path.replace(lineSuffix, ""))
  );
}

function isNetworkShare(path: string): boolean {
  return (
    path.startsWith("\\\\") ||
    (path.startsWith("//") && !isRemoteProjectPath(path))
  );
}

function hasPathShape(value: string): boolean {
  const path = value.replace(lineSuffix, "");
  return (
    !loneSymbol.test(path) &&
    !invisibleOrUnsafe.test(path) &&
    isFileTarget(value) &&
    (/[/\\]/.test(path) || /\.[\w-]+$/u.test(path))
  );
}

function replyLink(href: string): string {
  return replyFileTargetPrefix + encodeURIComponent(href);
}

export function linkReplyFileTargets() {
  const visit = (node: Node): void => {
    if (node.tagName === "a") {
      const properties = node.properties;
      const href = properties?.href;
      if (
        properties &&
        typeof href === "string" &&
        !/^(?:#|https?:\/\/)/i.test(href)
      ) {
        const decoded = decodeReplyTarget(href);
        if (decoded && isFileTarget(decoded)) properties.href = replyLink(href);
      }
      return;
    }
    if (!node.children || (node.tagName && unsubstituted.has(node.tagName)))
      return;
    // 多数段落只有正文和网页链接。实际命中文件路径才分配替换节点数组。
    const children = node.children;
    let result: Node[] | undefined;
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      if (
        child.type !== "text" ||
        !child.value ||
        !/[.\\/]/.test(child.value)
      ) {
        visit(child);
        result?.push(child);
        continue;
      }
      const text = child.value;
      let cursor = 0;
      for (const match of text.matchAll(pathToken)) {
        const token = match[0];
        const quoted = /^["'“‘]/u.test(token);
        const target = quoted
          ? token.slice(1, -1)
          : token.replace(/[.:]+$/, "");
        if (!target || !hasPathShape(target)) continue;
        result ??= children.slice(0, index);
        const start = (match.index ?? 0) + Number(quoted);
        if (start > cursor)
          result.push({ type: "text", value: text.slice(cursor, start) });
        result.push({
          type: "element",
          tagName: "a",
          properties: {
            href:
              bareReplyFileTargetPrefix +
              encodeURIComponent(target.replaceAll("%", "%25")),
          },
          children: [{ type: "text", value: target }],
        });
        cursor = start + target.length;
      }
      if (cursor === 0) result?.push(child);
      else if (cursor < text.length)
        result?.push({ type: "text", value: text.slice(cursor) });
    }
    if (result) node.children = result;
  };
  return visit;
}

export function resolveReplyFile(
  href: string,
  root?: string,
): FileReference | null {
  const decoded = decodeReplyTarget(href)?.trim();
  if (
    !decoded ||
    decoded.startsWith("#") ||
    !isFileTarget(decoded) ||
    invisibleOrUnsafe.test(decoded) ||
    loneSymbol.test(decoded.replace(lineSuffix, ""))
  )
    return null;
  if (fileUrl.test(decoded)) {
    try {
      const url = new URL(href);
      if (url.hostname && url.hostname !== "localhost") return null;
    } catch {
      return null;
    }
  }
  if (isNetworkShare(decoded)) return null;
  if (fileUrl.test(decoded) || isAbsolutePath(decoded)) {
    const reference = resolveFileReference("", href);
    if (
      !reference ||
      loneSymbol.test(reference.path) ||
      isNetworkShare(reference.path) ||
      (drivePath.test(reference.path) && reference.path.slice(2).includes(":"))
    )
      return null;
    return reference;
  }
  return root ? resolveRelativeFileReference(root, href) : null;
}
