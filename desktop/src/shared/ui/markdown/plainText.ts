import remarkParse from "remark-parse";
import { unified } from "unified";

interface Node {
  readonly type: string;
  readonly value?: string;
  readonly alt?: string | null;
  readonly children?: readonly Node[];
}

const parser = unified().use(remarkParse);
/** 里面是一行文字的几种，内容直接连起来；其余的各占一段。 */
const lineTypes: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "emphasis",
  "strong",
  "link",
  "linkReference",
]);

function read(node: Node): string {
  if (node.type === "html") return "";
  if (node.type === "break") return " ";
  if (node.type === "image") return node.alt ?? "";
  // 删除线和待办的方框不在基本语法里，会留在文字中。
  if (node.type === "text")
    return (node.value ?? "").replace(/~~|^\[[ xX]\]\s+/g, "");
  if (node.value !== undefined) return node.value;
  return (node.children ?? [])
    .map(read)
    .filter(Boolean)
    .join(lineTypes.has(node.type) ? "" : " ");
}

/** 表格只留每格的文字。 */
const withoutTables = (text: string) =>
  text.replace(/^\s*\|.*\|\s*$/gm, (row) =>
    /[^\s|:-]/.test(row) ? row.replaceAll("|", " ").trim() : "",
  );

/** 去掉 Markdown 标记，连成一段；用在只放得下一两行的预览里。 */
export const markdownPlainText = (text: string) =>
  read(parser.parse(withoutTables(text)))
    .replace(/\s+/g, " ")
    .trim();
