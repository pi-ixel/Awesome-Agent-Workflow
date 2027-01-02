import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { pathName } from "../../../shared/panelPaths.ts";
import { usePanelLocation } from "../../../shared/ui/panelLocation.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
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
  tabId,
  path,
  createDraft,
  isActive,
  append,
  onDirty,
}: {
  readonly host: PresentationHost;
  readonly tabId?: string;
  readonly path: string;
  readonly createDraft?: boolean;
  readonly isActive: boolean;
  readonly append: (handle: PresentationHandle, text: string) => boolean;
  readonly onDirty?: (path: string, source: symbol, dirty: boolean) => void;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const location = usePanelLocation();
  const [initialPage] = useState(() => location?.read("slide", tabId));
  const dirtySource = useRef(Symbol());
  const [hasOpened, setOpened] = useState(isActive);
  const [handle, setHandle] = useState<PresentationHandle>();
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);
  const syncPaneResize = useCallback(() => {
    const element = iframe.current;
    if (!handle || !element?.contentWindow) return;
    const workspace = element.closest<HTMLElement>("[data-panel-dragging]");
    element.contentWindow.postMessage(
      {
        kind: "aaw:presentation:pane-resize",
        active: workspace?.dataset.panelDragging === "true",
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
  }, [createDraft, hasOpened, host, path, attempt]);

  useLayoutEffect(() => {
    if (handle) return watchHostAppearance(syncAppearance);
  }, [handle, syncAppearance]);
  useLayoutEffect(() => {
    // 编辑器视口始终贴合面板，跨进程只同步拖动状态，避免松手时旧画面错位。
    const workspace = iframe.current?.closest<HTMLElement>(
      "[data-panel-dragging]",
    );
    if (!workspace) return;
    const observer = new MutationObserver(syncPaneResize);
    observer.observe(workspace, {
      attributes: true,
      attributeFilter: ["data-panel-dragging"],
    });
    if (workspace.dataset.panelDragging === "true") syncPaneResize();
    return () => observer.disconnect();
  }, [syncPaneResize]);

  useEffect(() => {
    const source = dirtySource.current;
    return () => onDirty?.(path, source, false);
  }, [onDirty, path]);

  useLayoutEffect(() => {
    if (!handle) return;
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
        data.kind === "aaw:presentation:page" &&
        "page" in data &&
        typeof data.page === "number" &&
        Number.isSafeInteger(data.page) &&
        data.page >= 0
      ) {
        location?.save("slide", String(data.page), tabId);
        return;
      }
      if (handle.readOnly) return;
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
  }, [append, handle, host, isActive, onDirty, path, location, tabId]);

  if (error)
    return (
      <p role="alert" className="p-3 text-danger-ink">
        {error}
        <ActionButton
          tone="secondary"
          size="compact"
          onClick={() => {
            setError(undefined);
            retry((n) => n + 1);
          }}
        >
          重试
        </ActionButton>
      </p>
    );
  if (!handle)
    return isActive ? (
      <p role="status" className="p-3 text-ink-mute">
        正在打开演示文稿…
      </p>
    ) : null;
  const editorUrl = new URL(handle.url);
  if (initialPage && /^\d+$/.test(initialPage))
    editorUrl.searchParams.set("slide", initialPage);
  if (!handle.readOnly) editorUrl.searchParams.set("editor", handle.lease);
  return (
    <div className="relative size-full overflow-clip">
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
        className="absolute inset-0 size-full border-0"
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
