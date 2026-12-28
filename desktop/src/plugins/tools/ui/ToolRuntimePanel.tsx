import { useLayoutEffect, useRef, useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { ToolPanelBounds } from "../../host/service.ts";
import type { ToolPackage } from "../types.ts";
import { toneOf, toolGlyph } from "./mark.ts";
import type { ToolPanelPresentation } from "./presentation.ts";

const floatingChat = '[data-side-pane-full-view-host="floating"]';

function panelBounds(viewport: HTMLElement): ToolPanelBounds | null {
  if (viewport.querySelector(".tool-runtime-error")) return null;
  const rect = viewport.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(window.innerWidth, rect.right);
  const bottom = Math.min(window.innerHeight, rect.bottom);
  if (right - left < 2 || bottom - top < 2 || document.hidden) return null;

  // 原生窗口无法用 CSS 叠层覆盖。弹层遮住面板时先隐藏工具，避免挡住操作。
  const overlays = document.querySelectorAll(
    '[aria-modal="true"], dialog[open], [role="menu"], [popover]',
  );
  for (const overlay of overlays) {
    if (overlay.contains(viewport) || viewport.contains(overlay)) continue;
    const bounds = overlay.getBoundingClientRect();
    if (
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.left < right &&
      bounds.right > left &&
      bounds.top < bottom &&
      bounds.bottom > top &&
      getComputedStyle(overlay).visibility !== "hidden"
    )
      return null;
  }
  const onTop = document.elementFromPoint(
    (left + right) / 2,
    (top + bottom) / 2,
  );
  if (!viewport.contains(onTop) && !onTop?.closest(floatingChat)) return null;
  const scale = window.devicePixelRatio || 1;
  const x = Math.ceil(left * scale);
  const y = Math.ceil(top * scale);
  const chat = document.querySelector(floatingChat)?.getBoundingClientRect();
  // 给重叠的聊天浮窗留出原生窗口空区，同时保持工具 WebView 原尺寸。
  const cutout =
    chat &&
    chat.width > 0 &&
    chat.height > 0 &&
    chat.left < right &&
    chat.right > left &&
    chat.top < bottom &&
    chat.bottom > top
      ? {
          left: Math.max(0, Math.floor(chat.left * scale) - x),
          top: Math.max(0, Math.floor(chat.top * scale) - y),
          right:
            Math.min(Math.floor(right * scale), Math.ceil(chat.right * scale)) -
            x,
          bottom:
            Math.min(
              Math.floor(bottom * scale),
              Math.ceil(chat.bottom * scale),
            ) - y,
        }
      : undefined;
  return {
    x,
    y,
    width: Math.max(1, Math.floor(right * scale) - x),
    height: Math.max(1, Math.floor(bottom * scale) - y),
    ...(cutout && cutout.left < cutout.right && cutout.top < cutout.bottom
      ? { cutout }
      : {}),
  };
}

/** 工作台上的正式工具面板。业务页面和独立窗口由同一个工具会话加载。 */
export function ToolRuntimePanel({
  tool,
  project,
  presentation,
  openRequest,
}: {
  tool: ToolPackage;
  project: string;
  presentation: ToolPanelPresentation;
  openRequest?: number;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [error, setError] = useState("");
  const [openingWindow, setOpeningWindow] = useState(false);
  const toolId = tool.id;

  useLayoutEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const viewport = node;
    const identity = { project, toolId };
    let disposed = false;
    let attached = false;
    let sending = false;
    let frame = 0;
    let last = "";
    const fail = (cause: unknown) => {
      if (disposed) return;
      attached = false;
      setError(describeUnknownError(cause));
      setStatus("error");
      void presentation.layout(identity, null).catch(console.warn);
    };
    const schedule = () => {
      if (!disposed && attached && !frame) frame = requestAnimationFrame(sync);
    };
    function sync() {
      frame = 0;
      if (disposed || sending || !attached) return;
      const bounds = panelBounds(viewport);
      const signature = JSON.stringify(bounds);
      if (last === signature) return;
      last = signature;
      sending = true;
      void presentation
        .layout(identity, bounds)
        .then((exists) => {
          if (!exists) fail("工具会话已结束，可以在这里重新打开。");
          else if (!disposed && bounds) setStatus("ready");
        })
        .catch(fail)
        .finally(() => {
          sending = false;
          schedule();
        });
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    const dom = new MutationObserver(schedule);
    dom.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "open", "aria-modal"],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("visibilitychange", schedule);

    void presentation
      .attach(identity)
      .then(() => {
        if (disposed) return;
        setStatus((current) => (current === "error" ? "loading" : current));
        attached = true;
        schedule();
      })
      .catch(fail);
    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      dom.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("visibilitychange", schedule);
      void presentation.layout(identity, null).catch(console.warn);
    };
  }, [attempt, openRequest, presentation, project, toolId]);

  async function openWindow() {
    setOpeningWindow(true);
    try {
      await presentation.service.openTool({ toolId, target: "window" });
    } catch (cause) {
      setError(describeUnknownError(cause));
      setStatus("error");
    } finally {
      setOpeningWindow(false);
    }
  }

  return (
    <section
      className="aaw-tools tool-runtime-panel"
      aria-label={`${tool.name} 工具`}
    >
      <header className="tool-runtime-header">
        <div className="tool-runtime-identity">
          <span
            className={`tool-runtime-mark ${toneOf(tool.id)}`}
            aria-hidden="true"
          >
            {toolGlyph(tool)}
          </span>
          <div className="tool-runtime-title">
            <h2 data-hint={tool.name}>{tool.name}</h2>
            <span>v{tool.version}</span>
          </div>
        </div>
        <ActionButton
          tone="ghost"
          type="button"
          disabled={openingWindow}
          data-hint="在独立窗口重新打开"
          onClick={() => void openWindow()}
          trailingIcon={<span aria-hidden="true">↗</span>}
        >
          独立窗口
        </ActionButton>
      </header>
      <div
        className="tool-runtime-viewport"
        ref={viewportRef}
        data-tool-viewport=""
      >
        {status === "loading" && <p role="status">正在打开工具…</p>}
        {status === "error" && (
          <div className="tool-runtime-error">
            <p role="alert">{error}</p>
            <ActionButton
              size="regular"
              tone="secondary"
              type="button"
              onClick={() => {
                setStatus("loading");
                setAttempt((value) => value + 1);
              }}
            >
              重试
            </ActionButton>
          </div>
        )}
      </div>
    </section>
  );
}
