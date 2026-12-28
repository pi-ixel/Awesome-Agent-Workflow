import { EditorView, type Tooltip } from "@codemirror/view";
import type { SignatureEntry } from "../editor/intelligence.ts";

export const assistTheme = EditorView.theme({
  ".aaw-definition-link, .aaw-definition-link *": {
    color: "var(--color-accent-ink)",
    textDecoration: "underline",
    cursor: "pointer",
  },
  ".cm-tooltip.aaw-assistance, .cm-tooltip .aaw-assistance": {
    background: "var(--color-surface)",
    color: "var(--color-ink)",
    border: "1px solid var(--color-line)",
    boxShadow: "var(--shadow-floating)",
    borderRadius: "var(--radius-control)",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--text-ui-sm)",
    maxWidth: "min(40rem,85vw)",
    overflow: "auto",
  },
  ".aaw-assistance [role=listbox]": {
    maxHeight: "calc(6 * 1.9rem)",
    overflowY: "auto",
    minWidth: "min(16rem,65vw,100%)",
  },
  ".aaw-assistance [role=option]": {
    display: "flex",
    width: "100%",
    gap: ".75em",
    boxSizing: "border-box",
    alignItems: "center",
    justifyContent: "space-between",
    cursor: "pointer",
    padding: "0 0.6rem",
    lineHeight: "1.9rem",
    whiteSpace: "nowrap",
  },
  ".aaw-assistance [role=option] > *": {
    minWidth: "0",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  ".aaw-assistance [role=option] small": {
    flexShrink: "2",
  },
  '.aaw-assistance [role=option][aria-selected="true"]': {
    background: "var(--color-selected)",
  },
  ".aaw-assistance [role=option]:hover": {
    background: "var(--color-surface-hover)",
  },
  ".aaw-assistance small": {
    color: "var(--color-ink-subtle)",
    fontFamily: "inherit",
  },
  ".aaw-assistance p": {
    padding: ".35rem .6rem",
    margin: "0",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  ".aaw-assistance strong": {
    color: "var(--color-accent-ink)",
    textDecoration: "underline",
  },
  ".cm-tooltip-hover:has(.aaw-definition-card)": {
    border: "none",
    background: "transparent",
    padding: "0.25rem",
  },
  ".cm-tooltip .aaw-assistance.aaw-definition-card": {
    padding: ".6rem .8rem",
    maxWidth: "min(29rem,85vw)",
    fontFamily: "var(--font-sans)",
  },
  ".aaw-definition-card p": {
    color: "var(--color-ink-subtle)",
    fontSize: "var(--text-ui-caption)",
    padding: "0",
    lineHeight: "1.5",
  },
  ".aaw-definition-card p.aaw-definition-signature": {
    color: "var(--color-ink)",
    fontSize: "var(--text-ui-sm)",
    margin: ".35rem 0",
  },
  ".aaw-definition-card p:nth-child(4)": {
    marginTop: ".2rem",
  },
  ".aaw-problem-error": {
    textDecoration: "underline wavy var(--color-danger-ink)",
    textUnderlineOffset: "3px",
  },
  ".aaw-problem-warning": {
    textDecoration: "underline wavy var(--color-warn-ink)",
    textUnderlineOffset: "3px",
  },
  ".aaw-problem-hint, .aaw-problem-unused": { opacity: "0.65" },
  ".aaw-problem-information": {
    textDecoration: "underline dotted var(--color-info-ink)",
    textUnderlineOffset: "3px",
  },
  ".aaw-problem-deprecated": { textDecoration: "line-through" },
});

export function providerReason(reason?: string, context?: "declaration") {
  switch (reason) {
    case "Only uniquely resolved direct calls are covered":
      return "部分结果，仅覆盖能唯一确定目标的直接调用";
    case "Only explicit Java source signatures and provable argument mismatches are covered":
      if (context === "declaration")
        return "部分结果，仅覆盖 Java 源码中声明的方法";
      return "仅检查 Java 源码中声明的方法和能确定的参数不匹配，其他问题可能未检出。";
    case "Rust path declarations only; local variables and inferred members are not enumerated":
      return "部分结果，仅列出 Rust 路径声明，不含局部变量和推断成员";
    case "Explicit interface members only":
      return "部分结果，仅列出显式接口成员";
    case "Local script declarations only":
      return "部分结果，仅覆盖本地脚本声明";
    default:
      return reason;
  }
}

export interface Choice {
  label: string;
  detail?: string;
  keepOpen?: boolean;
  run(): void;
}
export interface Menu {
  active: number;
  choices: Choice[];
  sync(): void;
}
function element(tag: string, text?: string) {
  const dom = document.createElement(tag);
  if (text) dom.textContent = text;
  return dom;
}

export function choicePopup(
  pos: number,
  title: string,
  choices: Choice[],
  reason?: string,
): { menu: Menu; tooltip: Tooltip } {
  const dom = element("div");
  dom.className = "aaw-assistance";
  const list = element("div");
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", title);
  dom.append(list);
  const menu: Menu = {
    active: 0,
    choices,
    sync: () => {
      for (let i = 0; i < list.children.length; i++)
        list.children[i]!.setAttribute(
          "aria-selected",
          String(i === menu.active),
        );
      const selected = list.children[menu.active] as HTMLElement | undefined;
      if (selected) {
        if (selected.offsetTop < list.scrollTop)
          list.scrollTop = selected.offsetTop;
        else if (
          selected.offsetTop + selected.offsetHeight >
          list.scrollTop + list.clientHeight
        )
          list.scrollTop =
            selected.offsetTop + selected.offsetHeight - list.clientHeight;
      }
    },
  };
  for (const choice of choices) {
    // The editor keeps keyboard focus and drives selection for this listbox.
    const option = element("div");
    option.append(element("span", choice.label));
    option.dataset.hint = [choice.label, choice.detail]
      .filter(Boolean)
      .join("\n");
    option.setAttribute("role", "option");
    if (choice.detail) option.append(element("small", choice.detail));
    option.onmousedown = (e) => e.preventDefault();
    option.onclick = () => choice.run();
    list.append(option);
  }
  menu.sync();
  if (reason) dom.append(element("p", reason));
  return { menu, tooltip: { pos, create: () => ({ dom }) } };
}

export function documentation(pos: number, lines: readonly string[]): Tooltip {
  return {
    pos,
    above: true,
    create() {
      const dom = element("div");
      dom.className = "aaw-assistance";
      dom.setAttribute("role", "tooltip");
      for (const line of lines) if (line) dom.append(element("p", line));
      return { dom };
    },
  };
}

export function declarationHint(
  pos: number,
  location: string,
  signature: string,
  symbol: string,
  coverage: string,
): Tooltip {
  return {
    pos,
    above: false,
    create() {
      const dom = element("div");
      dom.className = "aaw-assistance aaw-definition-card";
      dom.setAttribute("role", "tooltip");
      const line = element("p", signature);
      line.className = "aaw-definition-signature";
      // 仅标记签名中的独立名称，不补写返回类型或改写参数。
      const head = signature.split("(", 1)[0]!.trimEnd();
      const start = head.length - symbol.length;
      if (
        symbol &&
        head.endsWith(symbol) &&
        (!start || !/[\p{ID_Continue}$]/u.test(head[start - 1]!))
      ) {
        line.replaceChildren(
          signature.slice(0, start),
          element("b", symbol),
          signature.slice(head.length),
        );
      }
      dom.append(
        element("p", location),
        line,
        element("p", coverage ? "Ctrl + 单击查找声明" : "Ctrl + 单击转到声明"),
      );
      if (coverage) dom.append(element("p", coverage));
      return { dom };
    },
  };
}

function argumentSpan(signature: string, target: number) {
  const begin = signature.indexOf("(");
  if (begin < 0) return;
  let from = begin + 1,
    depth = 0,
    index = 0;
  for (let i = from; i < signature.length; i++) {
    const c = signature[i]!;
    if (!depth && (c === "," || c === ")")) {
      if (index++ === target) return { from, to: i };
      if (c === ")") return;
      from = i + 1;
    } else if ("({[<".includes(c)) depth++;
    else if (")}]>".includes(c)) depth = Math.max(0, depth - 1);
  }
}

export function signaturePopup(
  pos: number,
  item: SignatureEntry,
  reason?: string,
): Tooltip | undefined {
  const signature = item.signatures[item.activeSignature];
  if (!signature) return;
  const active =
    item.activeParameter == null
      ? undefined
      : argumentSpan(signature, item.activeParameter);
  return {
    pos,
    above: true,
    create() {
      const dom = element("div");
      dom.className = "aaw-assistance";
      dom.setAttribute("role", "tooltip");
      const line = element("p");
      if (item.signatures.length > 1)
        line.append(
          element(
            "small",
            item.activeSignature + 1 + "/" + item.signatures.length + "  ",
          ),
        );
      if (!active) line.append(signature);
      else
        line.append(
          signature.slice(0, active.from),
          element("strong", signature.slice(active.from, active.to)),
          signature.slice(active.to),
        );
      dom.append(line);
      if (reason) dom.append(element("p", reason));
      return { dom };
    },
  };
}
