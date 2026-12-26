import { codeOptions } from "../../../shared/codeOptions.ts";
import type { CandidatePage } from "../../host/types.ts";
import { watchScope } from "../codeNavigation/watch.ts";
import type { DocumentsService } from "../service.ts";

type Point = { line: number; character: number };
export type DefinitionTarget = {
  path: string;
  text: string;
  range: { start: Point; end: Point };
};
export interface JavaDefinitionHost {
  related?: readonly string[];
  // Scope is bound by the host, never derived from a returned workspace id.
  current: () => boolean;
  resolve: (
    path: string,
    source: string,
    position: Point,
  ) => Promise<DefinitionTarget | null>;
  candidates?: (
    op: "implementation" | "references" | "routes",
    path: string,
    source: string,
    position: Point,
  ) => Promise<CandidatePage>;
  begin?: (range: DefinitionTarget["range"]) => void;
  inspect?: (
    target: DefinitionTarget,
    valid: () => boolean,
    line: number,
  ) => void;
  dismiss?: () => void;
  show?: (
    operation: "implementation" | "references" | "routes",
    page: CandidatePage,
    valid: () => boolean,
    line: number,
  ) => void;
  canRefresh?: boolean;
  cancel: () => void;
  invalidate: () => void;
  // The host must check the ticket again after any await before changing tabs.
  open: (
    target: DefinitionTarget,
    current: () => boolean,
    line: number,
  ) => void;
  unavailable: () => void;
}

function boundary(view: HTMLElement, p: Point): [Text, number] | null {
  const code = view.querySelector(`[data-file-line="${p.line + 1}"] code`);
  if (!code) return null;
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let offset = p.character;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    if (offset <= text.length) return [text, offset];
    offset -= text.length;
  }
  return null;
}

// DOM text offsets and H1 positions are both UTF-16 code units. Never count the gutter.
export function revealJavaTarget(view: HTMLElement, target: DefinitionTarget, center = true) {
  const { start, end } = target.range;
  const from = boundary(view, start),
    to = boundary(view, end);
  if (!from || !to) return false;
  const selected = document.createRange();
  selected.setStart(...from);
  selected.setEnd(...to);
  if (selected.collapsed) return false;
  const lines = target.text.split("\n");
  for (let i = start.line; i <= end.line; i++) {
    if (
      view
        .querySelector(`[data-file-line="${i + 1}"] code`)
        ?.textContent?.replace(/(\r\n?|\n)$/, "") !==
      (lines[i]?.replace(/(\r\n?|\n)$/, "") || " ")
    )
      return false;
  }
  const selection = window.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(selected);
  if (center) from[0].parentElement?.scrollIntoView({ block: "center" });
  return true;
}

export function bindJavaDefinition(
  view: HTMLElement,
  documents: Pick<DocumentsService, "watch">,
  root: string,
  path: string,
  source: string,
  host: JavaDefinitionHost,
) {
  let epoch = 0,
    live = true,
    ready = false,
    stop: (() => void) | undefined;
  let broken = false;
  const invalidate = (failed = false) => {
    if (live) {
      broken ||= failed;
      ready = !broken && !!host.canRefresh;
      epoch++;
      host.invalidate();
    }
  };
  // Reuse the panel event stream. An id-only notification cannot certify a new snapshot.
  void Promise.allSettled(
    [root, ...(host.related ?? [])].map((r) =>
      watchScope(documents, r, invalidate),
    ),
  )
    .then((results) => {
      const close = () => {
        for (const r of results) if (r.status === "fulfilled") r.value();
      };
      if (results.some((r) => r.status === "rejected")) {
        close();
        throw Error("无法监听关联目录");
      }
      return close;
    })
    .then((release) => {
      if (!live) {
        release();
        return;
      }
      stop = release;
      if (epoch === 0) ready = true;
    })
    .catch(() => {
      invalidate();
      ready = false;
    });
  let inspecting = false;
  function key(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.metaKey ||
      view.closest('[hidden],[inert],[aria-hidden="true"]') ||
      (event.target instanceof Element &&
        event.target.closest(
          "input,textarea,[contenteditable=true],[role=dialog],.xterm,[data-browser-viewport]",
        ))
    )
      return;
    if (
      event.target instanceof Element &&
      event.target !== view.ownerDocument.body &&
      !view.contains(event.target)
    )
      return;
    if (event.key === "Escape" && inspecting) {
      event.preventDefault();
      inspecting = false;
      epoch++;
      host.cancel();
      host.dismiss?.();
      return;
    }
    const peek =
      codeOptions.read().inline && !!host.inspect &&
      event.ctrlKey &&
      event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "i";
    if (event.shiftKey && !peek) return;
    const operation = peek
      ? "definition"
      : event.altKey && event.key === "F7" && !event.ctrlKey
          ? "references"
          : event.ctrlKey && event.key.toLowerCase() === "b"
            ? event.altKey
              ? "implementation"
              : "definition"
            : null;
    if (!operation) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        "input,textarea,[contenteditable=true],[role=dialog]",
      )
    )
      return;
    const selected = window.getSelection();
    if (!selected?.rangeCount) return;
    const range = selected.getRangeAt(0);
    const code = (
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement
    )?.closest("code");
    const row = code?.closest<HTMLElement>("[data-file-line]");
    if (
      !code ||
      !row ||
      !view.contains(row) ||
      !code.contains(range.endContainer)
    )
      return;
    event.preventDefault();
    // Tauri debug builds also toggle DevTools in a document bubble listener.
    // Only consume the shortcut after a code selection has been verified.
    if (peek || event.ctrlKey) event.stopPropagation();
    const line = Number(row.dataset.fileLine) - 1;
    if (
      !ready ||
      !host.current() ||
      source.split("\n")[line]?.replace(/(\r\n?|\n)$/, "") !==
        code.textContent?.replace(/(\r\n?|\n)$/, "")
    ) {
      host.unavailable();
      return;
    }
    const before = document.createRange();
    before.selectNodeContents(code);
    before.setEnd(range.startContainer, range.startOffset);
    const character = before.toString().length;
    inspecting = peek;
    host.begin?.({
      start: { line, character },
      end: { line, character: character + range.toString().length },
    });
    const ticket = ++epoch;
    const current = () => live && ready && epoch === ticket && host.current();
    if (operation !== "definition") {
      if (!host.candidates || !host.show) {
        host.unavailable();
        return;
      }
      void host
        .candidates(operation, path, source, {
          line,
          character: before.toString().length,
        })
        .then((page) => {
          if (current()) host.show?.(operation, page, current, line + 1);
        })
        .catch(() => {
          if (current()) host.unavailable();
        });
      return;
    }
    void host
      .resolve(path, source, { line, character: before.toString().length })
      .then((target) => {
        if (!current()) return;
        if (!target) {
          inspecting = false;
          host.unavailable();
          return;
        }
        if (peek) host.inspect?.(target, current, line + 1);
        else host.open(target, current, line + 1);
      })
      .catch(() => {
        if (current()) host.unavailable();
      });
  }
  const dismiss = () => {
    if (inspecting) {
      inspecting = false;
      epoch++;
      host.cancel();
      host.dismiss?.();
    }
  };
  const captureNavigation = (event: KeyboardEvent) => {
    if (event.ctrlKey && (event.shiftKey ? event.key.toLowerCase() === "i" : event.key.toLowerCase() === "b"))
      key(event);
  };
  view.ownerDocument.addEventListener("keydown", captureNavigation, true);
  view.addEventListener("dismiss-code-peek", dismiss);
  view.ownerDocument.addEventListener("keydown", key);
  return () => {
    live = false;
    epoch++;
    stop?.();
    host.cancel();
    view.ownerDocument.removeEventListener("keydown", captureNavigation, true);
    view.removeEventListener("dismiss-code-peek", dismiss);
    view.ownerDocument.removeEventListener("keydown", key);
  };
}
