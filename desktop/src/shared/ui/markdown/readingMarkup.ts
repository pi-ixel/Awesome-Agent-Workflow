import type { Element, Root } from "hast";
import type { Plugin } from "unified";

const calloutPattern =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/u;

function visibleText(node: Element): string {
  return node.children
    .map((child) =>
      child.type === "text"
        ? child.value
        : child.type === "element"
          ? child.tagName === "img"
            ? String(child.properties.alt ?? "")
            : visibleText(child)
          : "",
    )
    .join("");
}

function headingSlug(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .normalize("NFC")
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
      .replace(/\s+/gu, "-") || "section"
  );
}

export const rehypeReadingMarkup: Plugin<[], Root> = () => (root, file) => {
  const names = new Set<string>();
  const nextSuffix = new Map<string, number>();
  let source: string | undefined;
  let sourceLines: string[] | undefined;
  function visit(node: Root | Element, task?: Element) {
    if (node.type === "element") {
      if (/^h[1-6]$/u.test(node.tagName)) {
        const name = headingSlug(visibleText(node));
        let slug = name;
        let suffix = nextSuffix.get(name) ?? 1;
        while (names.has(slug)) slug = name + "-" + suffix++;
        nextSuffix.set(name, suffix);
        names.add(slug);
        node.properties["data-markdown-slug"] = slug;
      } else if (node.tagName === "table") {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        const header = node.children.find(
          (child): child is Element =>
            child.type === "element" && child.tagName === "thead",
        );
        const body = node.children.find(
          (child): child is Element =>
            child.type === "element" && child.tagName === "tbody",
        );
        const headerRow = header?.children.find(
          (child) => child.type === "element",
        );
        node.properties["data-table-rows"] =
          body?.children.filter(
            (child) => child.type === "element" && child.tagName === "tr",
          ).length ?? 0;
        node.properties["data-table-columns"] =
          headerRow?.children.filter(
            (child) => child.type === "element" && child.tagName === "th",
          ).length ?? 0;
        if (start !== undefined && end !== undefined && end > start) {
          source ??= String(file.value ?? "");
          // 保留源码中的链接、对齐冒号与转义；去掉嵌套表格的公共缩进。
          const indent = (node.position?.start.column ?? 1) - 1;
          node.properties["data-table-source"] = source
            .slice(start, end)
            .replace(/\r?\n( +)/gu, (newline, spaces: string) =>
              newline.slice(
                0,
                newline.length - Math.min(indent, spaces.length),
              ),
            );
        }
      } else if (
        node.tagName === "pre" &&
        node.position?.start.line !== undefined
      ) {
        source ??= String(file.value ?? "");
        sourceLines ??= source.split(/\r\n|[\r\n]/u);
        const meta = sourceLines[node.position.start.line - 1]?.match(
          /^\s*(?:\x60{3,}|~{3,})\s*\S+\s+(.+)$/u,
        )?.[1];
        if (meta) node.properties["data-code-meta"] = meta.slice(0, 160);
      } else if (node.tagName === "blockquote") {
        const paragraph = node.children.find(
          (child) => child.type === "element",
        );
        const first = paragraph?.children[0];
        const marker =
          first?.type === "text" ? first.value.match(calloutPattern) : null;
        if (marker && first?.type === "text") {
          node.properties["data-markdown-callout"] = marker[1]!.toLowerCase();
          first.value = first.value.slice(marker[0].length);
        }
      } else if (node.tagName === "li") {
        task =
          Array.isArray(node.properties.className) &&
          node.properties.className.includes("task-list-item")
            ? node
            : undefined;
      } else if (
        task &&
        node.tagName === "input" &&
        node.properties.type === "checkbox"
      ) {
        const line = task.position?.start.line;
        task.properties["data-markdown-task"] = node.properties.checked
          ? "checked"
          : "unchecked";
        if (line !== undefined) {
          source ??= String(file.value ?? "");
          sourceLines ??= source.split(/\r\n|[\r\n]/u);
          node.properties["data-task-line"] = line;
          node.properties["data-task-source"] = sourceLines[line - 1] ?? "";
        }
      } else if (node.tagName === "td") {
        const label = visibleText(node).trim();
        if (
          /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:%|‰)?$/u.test(label)
        ) {
          node.properties["data-markdown-number"] = "";
        } else if (label.length >= 28) {
          node.properties["data-markdown-long"] = "";
        }
      }
    }
    for (const child of node.children)
      if (child.type === "element") visit(child, task);
    if (
      node.type === "element" &&
      node.tagName === "li" &&
      node.properties["data-markdown-task"] === "checked"
    ) {
      const bodyEnd = node.children.findIndex(
        (child) =>
          child.type === "element" &&
          (child.tagName === "ol" || child.tagName === "ul"),
      );
      const body = node.children.splice(
        0,
        bodyEnd < 0 ? node.children.length : bodyEnd,
      );
      node.children.unshift({
        type: "element",
        tagName: "div",
        properties: { className: ["markdown-task-text"] },
        children: body,
      });
    }
  }
  visit(root);
};

export function scrollToMarkdownHeading(heading: HTMLElement): void {
  const reduced = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  heading.scrollIntoView({
    block: "start",
    behavior: reduced ? "auto" : "smooth",
  });
}

export function replaceTaskMarker(
  text: string,
  line: number,
  expected: string,
  checked: boolean,
): string | null {
  const lines = text.split(/(\r\n|\n|\r)/u);
  const index = (line - 1) * 2;
  const current = lines[index];
  if (current !== expected) return null;
  const next = current.replace(
    /^([ \t]*(?:>[ \t]*)*(?:[-+*]|\d{1,9}[.)])[ \t]+\[)[ xX](\])/u,
    "$1" + (checked ? "x" : " ") + "$2",
  );
  if (next === current) return null;
  lines[index] = next;
  return lines.join("");
}
