import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { pathName } from "../../../shared/panelPaths.ts";
import { watchHostAppearance } from "../../../shared/styles/watchHostAppearance.ts";
import { PresentationOverlays } from "./PresentationOverlays.tsx";
import type {
  PresentationHandle,
  PresentationHost,
} from "../../host/service.ts";

const editorThemeTokens = {
  base: "--color-base",
  panel: "--color-surface",
  sidebar: "--color-sidebar",
  ink: "--color-ink",
  muted: "--color-ink-mute",
  line: "--color-line",
  "field-line": "--color-line-strong",
  "arrow-color": "--color-ink-faint",
  "control-line": "--color-control-line",
  hover: "--color-surface-hover",
  selected: "--color-selected",
  focus: "--color-focus-ring",
  danger: "--color-danger-ink",
};

const editorControlTokens = {
  "radius-control": "--radius-control",
  "radius-popover": "--radius-popover",
  "radius-panel": "--radius-panel",
  "shadow-floating": "--shadow-md",
  "icon-unit": "--ui-icon-unit",
};

export function PresentationEditor({
  host,
  path,
  createDraft,
  isActive,
  append,
  onDirty,
}: {
  readonly host: PresentationHost;
  readonly path: string;
  readonly createDraft?: boolean;
  readonly isActive: boolean;
  readonly append: (handle: PresentationHandle, text: string) => boolean;
  readonly onDirty?: (path: string, source: symbol, dirty: boolean) => void;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const dirtySource = useRef(Symbol());
  const [hasOpened, setOpened] = useState(isActive);
  const [handle, setHandle] = useState<PresentationHandle>();
  const [error, setError] = useState<string>();
  const syncPaneResize = useCallback(() => {
    const element = iframe.current;
    const surface = pane.current;
    if (!handle || !element?.contentWindow || !surface) return;
    const workspace = surface.closest<HTMLElement>("[data-panel-dragging]");
    const width =
      workspace?.dataset.panelDragging === "true"
        ? Math.floor(surface.getBoundingClientRect().width)
        : 0;
    element.contentWindow.postMessage(
      {
        kind: "aaw:presentation:pane-resize",
        width,
      },
      new URL(handle.url).origin,
    );
  }, [handle]);
  const syncAppearance = useCallback(() => {
    const frame = iframe.current?.contentWindow;
    if (!handle || !frame) return;
    const root = document.documentElement;
    const styles = getComputedStyle(root);
    const resolveTokens = (tokens: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(tokens).map(([key, token]) => [
          key,
          styles.getPropertyValue(token).trim(),
        ]),
      );
    frame.postMessage(
      {
        kind: "aaw:presentation:appearance",
        scheme: styles.colorScheme === "dark" ? "dark" : "light",
        colors: resolveTokens(editorThemeTokens),
        controls: resolveTokens(editorControlTokens),
      },
      new URL(handle.url).origin,
    );
  }, [handle]);
  if (isActive && !hasOpened) setOpened(true);
  // 首次激活时立即请求独立进程，与宿主绘制并行。后台标签不会提前打开文稿。
  useLayoutEffect(() => {
    if (!hasOpened) return;
    let disposed = false;
    const launch = host.open(path).catch((error: unknown) => {
      if (!disposed && createDraft) return host.open(path, true);
      throw error;
    });
    void launch.then(
      (opened) => {
        if (!disposed) setHandle(opened);
      },
      (reason: unknown) => {
        if (!disposed) setError(String(reason));
      },
    );
    return () => {
      disposed = true;
      void launch.then((opened) => host.release(opened.lease)).catch(() => {});
    };
  }, [createDraft, hasOpened, host, path]);

  useLayoutEffect(() => {
    if (handle) return watchHostAppearance(syncAppearance);
  }, [handle, syncAppearance]);
  useLayoutEffect(() => {
    const element = iframe.current;
    const surface = pane.current;
    const workspace = surface?.closest<HTMLElement>("[data-panel-dragging]");
    if (!workspace || !surface || !element) return;
    let pinnedWidth = 0;
    const syncViewport = () => {
      const dragging = workspace.dataset.panelDragging === "true";
      if (dragging) {
        const width = surface.clientWidth;
        // 收窄沿用当前图层。首次超过图层宽度时，一次扩到剩余工作区宽度。
        const next =
          pinnedWidth === 0
            ? width
            : width > pinnedWidth
              ? workspace.clientWidth
              : pinnedWidth;
        if (next !== pinnedWidth) element.style.width = `${next}px`;
        pinnedWidth = next;
      } else if (pinnedWidth) {
        element.style.width = "";
        pinnedWidth = 0;
      }
      syncPaneResize();
    };
    const observer = new MutationObserver(syncViewport);
    observer.observe(workspace, {
      attributes: true,
      attributeFilter: ["data-panel-dragging"],
    });
    const sizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (workspace.dataset.panelDragging === "true") syncViewport();
          });
    sizes?.observe(surface);
    if (workspace.dataset.panelDragging === "true") syncViewport();
    return () => {
      observer.disconnect();
      sizes?.disconnect();
      element.style.width = "";
    };
  }, [syncPaneResize]);

  useEffect(() => {
    const source = dirtySource.current;
    return () => onDirty?.(path, source, false);
  }, [onDirty, path]);

  useLayoutEffect(() => {
    if (!handle || handle.readOnly) return;
    const origin = new URL(handle.url).origin;
    const receive = (event: MessageEvent<unknown>) => {
      const frame = iframe.current?.contentWindow;
      const data = event.data;
      if (
        !frame ||
        event.source !== frame ||
        event.origin !== origin ||
        typeof data !== "object" ||
        data === null ||
        !("kind" in data)
      )
        return;
      if (
        data.kind === "aaw:presentation:dirty" &&
        "dirty" in data &&
        typeof data.dirty === "boolean"
      ) {
        onDirty?.(path, dirtySource.current, data.dirty);
        return;
      }
      if (!("id" in data) || typeof data.id !== "string") return;
      const id = data.id;
      if (data.kind === "aaw:presentation:clipboard") {
        if (!isActive) return;
        const reply = (result: { ok: boolean; text?: string }) => {
          if (iframe.current?.contentWindow !== frame) return;
          frame.postMessage(
            { kind: "aaw:presentation:clipboard-result", id, ...result },
            origin,
          );
        };
        void host.readClipboardText().then(
          (text) => reply({ ok: true, text }),
          () => reply({ ok: false }),
        );
        return;
      }
      if (data.kind === "aaw:presentation:save-copy-path") {
        const reply = (ok: boolean, destination?: string | null) => {
          if (iframe.current?.contentWindow !== frame) return;
          frame.postMessage(
            {
              kind: "aaw:presentation:save-copy-path-result",
              id,
              ok,
              destination,
            },
            origin,
          );
        };
        if (!isActive) {
          reply(false);
          return;
        }
        void host.chooseCopyPath(path).then(
          (destination) => reply(true, destination),
          () => reply(false),
        );
        return;
      }
      if (
        !isActive ||
        data.kind !== "aaw:presentation:annotation" ||
        !("text" in data) ||
        typeof data.text !== "string" ||
        !data.text.trim()
      )
        return;
      const ok = append(handle, data.text);
      frame.postMessage(
        {
          kind: "aaw:presentation:annotation-result",
          id: data.id,
          ok,
          error: "当前会话输入框不可用",
        },
        origin,
      );
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [append, handle, host, isActive, onDirty, path]);

  if (error)
    return (
      <p role="alert" className="p-3 text-danger-ink">
        {error}
      </p>
    );
  if (!handle)
    return isActive ? (
      <p role="status" className="p-3 text-ink-mute">
        正在打开演示文稿…
      </p>
    ) : null;
  const editorUrl = new URL(handle.url);
  if (!handle.readOnly) editorUrl.searchParams.set("editor", handle.lease);
  return (
    <div ref={pane} className="relative size-full overflow-clip">
      <iframe
        ref={iframe}
        aria-label={pathName(path)}
        src={editorUrl.href}
        onLoad={() => {
          syncPaneResize();
          syncAppearance();
        }}
        sandbox={
          handle.readOnly
            ? "allow-scripts allow-same-origin"
            : "allow-scripts allow-same-origin allow-forms allow-modals"
        }
        className="absolute inset-y-0 right-0 size-full border-0"
      />
      {isActive && (
        <PresentationOverlays
          key={editorUrl.href}
          frameRef={iframe}
          origin={editorUrl.origin}
        />
      )}
    </div>
  );
}
