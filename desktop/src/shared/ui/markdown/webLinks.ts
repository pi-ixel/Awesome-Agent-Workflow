import type { Element, Parent } from "hast";
import type { Root, RootContent } from "mdast";
import type { Plugin } from "unified";

declare module "hast" {
  interface ElementData {
    originalWebUrl?: string;
    isBareUrlAtEnd?: boolean;
  }
}

type WebReferences = Map<number, string>;

declare module "vfile" {
  interface DataMap {
    webReferences?: WebReferences;
  }
}

const web = /^https?:\/\//i;
const destination = /^\]\(\s*(?=<?https?:\/\/)/i;

// 引用定义在转换成 HTML 树时消失。仅对含定义的文档，按解析器给出的标识关联原文区间。
export const remarkWebReferences: Plugin<[], Root> = () => (root, file) => {
  const source = String(file.value);
  if (!source.includes("]:") || !source.includes("://")) return;
  const definitions = new Map<string, string>();
  const links = new Map<number, string>();
  function visit(node: Root | RootContent): void {
    const start = node.position?.start.offset;
    if (
      node.type === "definition" &&
      start !== undefined &&
      !definitions.has(node.identifier)
    ) {
      const raw = source.slice(start, node.position?.end.offset);
      const url = /^\[.*?\]:\s*(?:<(https?:\/\/[^>]+)>|(https?:\/\/\S+))/i.exec(
        raw,
      );
      definitions.set(node.identifier, url?.[1] ?? url?.[2] ?? "");
    } else if (node.type === "linkReference" && start !== undefined) {
      links.set(start, node.identifier);
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  }
  visit(root);
  for (const [offset, id] of links) {
    const url = definitions.get(id);
    if (url) (file.data.webReferences ??= new Map()).set(offset, url);
  }
};

// GFM 把末尾标点分到相邻的文本节点。只补回参数值里的标点，保留正文和 Markdown 分隔符。
function bareSuffix(url: string, rest: string): string {
  if (!/[?#]/.test(url)) return "";
  const punctuation = /^[_~]+|^[!.]+(?=$|[*_~])/u.exec(rest)?.[0];
  if (punctuation) return punctuation;
  if (rest.startsWith("]") && url.lastIndexOf("[") > url.lastIndexOf("]"))
    return "]";
  // 裸空格通常是正文分界，只有紧接着的词还带有后续查询参数时才续接。
  return (
    /^ +[^\s<>()，。！？、；：&]+&[\w.-]+=[^\s<>()，。！？、；：]*/u.exec(
      rest,
    )?.[0] ?? ""
  );
}

function hasExtraClosingParen(url: string): boolean {
  let balance = 0;
  for (const char of url) {
    if (char === "(") balance++;
    if (char === ")") balance--;
  }
  return balance < 0;
}

/**
 * 在现有 Markdown 树中以节点的源码区间定位目标。只读取已通过网页链接校验的节点，
 * 不从显示名反查，不把 URL 表保存在消息或全局缓存中。
 */
export function preserveWebLink(
  node: Element,
  parent: Parent,
  index: number,
  source: string,
  references?: WebReferences,
) {
  const href = node.properties.href;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (
    typeof href !== "string" ||
    !web.test(href) ||
    start === undefined ||
    end === undefined
  )
    return;
  const token = source.slice(start, end);
  const next = parent.children[index + 1];
  const rest = next?.type === "text" ? next.value : "";
  let url: string;
  let consumed = 0;
  let isBareUrlAtEnd = false;
  const reference = references?.get(start);
  if (reference) {
    url = reference;
  } else if (web.test(token)) {
    // 中日韩排版插件已把紧随网址的中文标点和正文移到下一个节点。
    const label = node.children[0];
    if (label?.type !== "text" || !token.startsWith(label.value)) return;
    url = token.slice(0, label.value.length);
    const before = parent.children[index - 1];
    const prefix =
      before?.type === "text" && /\[([^[\]\n]*)\]\($/u.exec(before.value);
    const continuation = prefix && /^ +[^\s<>()][^<>()\n]*\)/u.exec(rest);
    if (prefix && continuation && before?.type === "text") {
      // 目标中有未转义的空格时，Markdown 会降级为“前缀 + 裸网址 + 后缀”。
      before.value = before.value.slice(0, -prefix[0].length);
      label.value = prefix[1]!;
      url += continuation[0].slice(0, -1);
      consumed = continuation[0].length;
    } else {
      // 外层括号包住裸链接时，中文标点前的右括号可能被自动识别进链接。
      if (
        source[start - 1] === "(" &&
        url.endsWith(")") &&
        hasExtraClosingParen(url) &&
        next?.type === "text"
      ) {
        url = url.slice(0, -1);
        next.value = ")" + rest;
      }
      const suffix = bareSuffix(url, rest);
      consumed = suffix.length;
      url += suffix;
      label.value = url;
      isBareUrlAtEnd =
        start + url.length === source.length ||
        /^[_*~]+$/u.test(source.slice(start + url.length));
    }
  } else if (token.startsWith("<") && token.endsWith(">")) {
    url = token.slice(1, -1);
  } else if (token.startsWith("[") && token.endsWith(")")) {
    // 从标签末尾开始，避免把标签内的图片地址当成外层链接。
    const labelEnd = node.children.at(-1)?.position?.end.offset ?? start + 1;
    const afterLabel = token.slice(labelEnd - start, -1);
    const match = destination.exec(afterLabel);
    if (!match) return;
    const raw = afterLabel.slice(match[0].length).trimEnd();
    if (raw.startsWith("<")) {
      const closing = raw.indexOf(">");
      if (closing === -1) return;
      url = raw.slice(1, closing);
    } else {
      // 标题本身可以带转义引号，目标在标题之前的空白处就已结束。
      const boundary =
        node.properties.title === undefined ? -1 : raw.search(/\s/u);
      url = boundary < 0 ? raw : raw.slice(0, boundary);
    }
    // 参数中的孤立右括号可能提前闭合链接。只接受紧邻的参数续段和实际的闭合括号。
    const tail = /^([^\s()<>&]+&[\w.-]+=[^\s()<>]*)\)/u.exec(rest);
    if (tail && url.includes("?")) {
      url += ")" + tail[1];
      consumed = tail[0].length;
    }
  } else return;
  if (!web.test(url)) return;
  if (consumed && next?.type === "text") next.value = rest.slice(consumed);
  if (url === href && !isBareUrlAtEnd) return;
  node.data ??= {};
  node.data.originalWebUrl = url;
  node.data.isBareUrlAtEnd = isBareUrlAtEnd;
}
