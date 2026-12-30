import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Spinner } from "../../../../shared/ui/controls.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import {
  FolderGlyph,
  MessageCircleIcon,
  MinusIcon,
} from "../../../../shared/ui/icons.tsx";
import { PageVisibility } from "../../../../shared/ui/PageVisibility.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import { useLayoutMotion } from "../../../../shared/ui/controls/useLayoutMotion.ts";
import { emptyPanel } from "../../layout/rightPanelStore.ts";
import type { PanelFullView } from "../../layout/types.ts";
import {
  readRightPanel,
  useRightPanelValue,
  useWorkbenchLayout,
} from "../bindings/layoutView.ts";
import {
  FullViewConversationContext,
  useRightPanelSlot,
  type FullViewConversationInfo,
} from "./fullViewContext.ts";
import "./FullViewHost.css";

const MARGIN = 16;
const MAX_WIDTH = 560;
const MAX_HEIGHT = 636;
const HEADER_HEIGHT = 46;
const BUBBLE_SIZE = 48;

type Mode = "normal" | "conversation" | "floating";
type Floating = PanelFullView["floating"];
type Position = { left: number; bottom: number };

function clamp(value: number, maximum: number): number {
  return Math.min(Math.max(0, maximum), Math.max(0, value));
}

export function FullViewHost({
  project,
  children,
}: {
  readonly project: string | null;
  readonly children: ReactNode;
}) {
  const workbenchLayout = useWorkbenchLayout();
  const panel = useRightPanelValue((state) =>
    project ? (state.projects[pathKey(project)] ?? emptyPanel) : emptyPanel,
  );
  const fullView = panel.open ? panel.fullView : undefined;
  const isParentVisible = useContext(PageVisibility);
  const isFullView = fullView !== undefined;
  const mode: Mode =
    fullView?.surface === "side-pane"
      ? "floating"
      : fullView
        ? "conversation"
        : "normal";
  const floating = fullView?.floating ?? "collapsed";
  const slot = useRightPanelSlot();
  const [isHovered, setHovered] = useState(false);
  const setFloating = useCallback(
    (floating: Floating) => {
      setHovered(false);
      if (project)
        readRightPanel(workbenchLayout).fullViewPatch(project, { floating });
    },
    [project, workbenchLayout],
  );

  const [conversation, setConversationInfo] =
    useState<FullViewConversationInfo | null>(null);
  const setConversation = useCallback((info: FullViewConversationInfo) => {
    setConversationInfo((current) =>
      current?.key === info.key &&
      current.title === info.title &&
      current.projectName === info.projectName &&
      current.running === info.running
        ? current
        : info,
    );
  }, []);
  const context = useMemo(
    () => ({
      isFullView: mode !== "normal",
      isFloating: mode === "floating",
      messagesHidden: mode === "floating" && floating !== "expanded",
      setConversation,
    }),
    [mode, floating, setConversation],
  );

  const moving = useLayoutMotion(mode, { scope: project });
  const [presented, setPresented] = useState(mode);
  const crossfade =
    moving && mode !== "conversation" && presented !== "conversation";
  const leaving = crossfade && presented !== mode;
  const presentation = leaving ? presented : mode;
  useEffect(() => {
    if (presented === mode) return;
    const timer = window.setTimeout(() => setPresented(mode), leaving ? 70 : 0);
    return () => window.clearTimeout(timer);
  }, [leaving, mode, presented]);

  const isFloating = presentation === "floating";
  const isExpanded = isFloating && floating === "expanded";
  const isMinimized = isFloating && floating === "minimized";
  const showHeader = isExpanded || (isFloating && !isMinimized && isHovered);
  const hostRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const position = useRef<Position | null>(null);
  const restoreState = useRef<"collapsed" | "expanded">("collapsed");
  const sessionKey = useRef(conversation?.key);
  const previousExpanded = useRef<boolean | null>(null);
  const resizeAnimation = useRef<Animation | null>(null);
  const drag = useRef<{
    pointer: number;
    x: number;
    y: number;
    from: Position;
    previous: Position | null;
  } | null>(null);
  const applyGeometry = useRef(() => {});
  const focusTarget = useRef<"bubble" | "minimize" | null>(null);
  const insidePointer = useRef(new WeakSet<Event>());

  useLayoutEffect(() => {
    position.current = null;
    restoreState.current = "collapsed";
    drag.current = null;
    focusTarget.current = null;
    previousExpanded.current = null;
    resizeAnimation.current?.cancel();
  }, [project, isFullView]);

  useLayoutEffect(() => {
    const previous = sessionKey.current;
    sessionKey.current = conversation?.key;
    if (!fullView || previous === undefined || previous === conversation?.key)
      return;
    position.current = null;
    restoreState.current = "collapsed";
    drag.current = null;
    previousExpanded.current = null;
    resizeAnimation.current?.cancel();
    setFloating("collapsed");
    applyGeometry.current();
  }, [conversation?.key, fullView, setFloating]);

  // 保留同一个会话和输入框节点。紧凑态裁剪消息区，展开时保留输入区底边。
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const wasExpanded = previousExpanded.current;
    previousExpanded.current = isFloating && !isMinimized ? isExpanded : null;
    const shouldAnimate =
      previousExpanded.current !== null &&
      wasExpanded !== null &&
      wasExpanded !== isExpanded &&
      window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
    const start = shouldAnimate ? getComputedStyle(host) : null;
    const from = start ? { height: start.height, bottom: start.bottom } : null;
    resizeAnimation.current?.cancel();
    if (!slot || presentation === "normal") {
      for (const property of [
        "left",
        "bottom",
        "width",
        "height",
        "--float-pane",
        "--float-header",
        "--float-width",
      ])
        host.style.removeProperty(property);
      applyGeometry.current = () => {};
      return;
    }

    let dock = host.querySelector<HTMLElement>("[data-composer-dock]");
    const apply = () => {
      const area = slot.getBoundingClientRect();
      const width = Math.max(0, Math.min(MAX_WIDTH, area.width - MARGIN * 2));
      const header = headerRef.current?.offsetHeight ?? 0;
      // 收起时也按展开后的可用空间排版，避免悬停或点击时改变长草稿的高度。
      const pane = Math.max(
        0,
        Math.min(MAX_HEIGHT, area.height - MARGIN * 2) - Math.max(header, HEADER_HEIGHT),
      );
      const clip = isExpanded ? pane : Math.min(pane, dock?.offsetHeight ?? 0);
      const size = isMinimized
        ? Math.min(BUBBLE_SIZE, area.width, area.height)
        : width;
      const height = isMinimized ? size : header + clip;
      const left = isMinimized
        ? area.width - MARGIN - size
        : (position.current?.left ?? (area.width - width) / 2);
      const bottom = isMinimized
        ? MARGIN
        : (position.current?.bottom ?? MARGIN);
      host.style.setProperty("--float-width", `${width}px`);
      host.style.setProperty("--float-pane", `${pane}px`);
      host.style.setProperty("--float-header", `${header}px`);
      host.style.left = `${area.left + (isFloating ? clamp(left, area.width - size) : 0)}px`;
      host.style.bottom = `${window.innerHeight - area.bottom + (isFloating ? clamp(bottom, area.height - height) : 0)}px`;
      host.style.width = `${isFloating ? size : area.width}px`;
      host.style.height = `${isFloating ? height : area.height}px`;
    };
    applyGeometry.current = apply;
    apply();
    if (from && (from.height !== host.style.height || from.bottom !== host.style.bottom)) {
      resizeAnimation.current = host.animate?.(
        [from, { height: host.style.height, bottom: host.style.bottom }],
        { duration: 200, easing: "ease-out" },
      ) ?? null;
    }
    const resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    resize?.observe(slot);
    if (headerRef.current) resize?.observe(headerRef.current);
    if (dock) resize?.observe(dock);
    const content = new MutationObserver(() => {
      if (dock?.isConnected) return;
      const next = host.querySelector<HTMLElement>("[data-composer-dock]");
      if (next === dock) return;
      if (dock) resize?.unobserve(dock);
      dock = next;
      if (dock) resize?.observe(dock);
      apply();
    });
    content.observe(host, { childList: true, subtree: true });
    window.addEventListener("resize", apply);
    return () => {
      resize?.disconnect();
      content.disconnect();
      window.removeEventListener("resize", apply);
    };
  }, [slot, presentation, isFloating, isExpanded, isMinimized, showHeader]);

  useLayoutEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    const button = hostRef.current?.querySelector<HTMLElement>(
      `[data-testid="full-view-${target}"]`,
    );
    if (!button) return;
    focusTarget.current = null;
    button.focus({ preventScroll: true });
  }, [isMinimized]);

  useEffect(() => {
    if (!isExpanded) return;
    let active = true;
    const handlePointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        hostRef.current?.contains(event.target)
      )
        return;
      // React 的捕获阶段也覆盖由聊天渲染的 portal 菜单。
      window.setTimeout(() => {
        if (active && !insidePointer.current.has(event))
          setFloating("collapsed");
      }, 0);
    };
    const handleNativePointer = () => setFloating("collapsed");
    document.addEventListener("pointerdown", handlePointer, true);
    document.addEventListener(
      "aaw:embedded-browser-pointer",
      handleNativePointer,
    );
    return () => {
      active = false;
      document.removeEventListener("pointerdown", handlePointer, true);
      document.removeEventListener(
        "aaw:embedded-browser-pointer",
        handleNativePointer,
      );
    };
  }, [isExpanded, setFloating]);

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      !slot ||
      !hostRef.current ||
      (event.target instanceof Element && event.target.closest("button"))
    )
      return;
    if (resizeAnimation.current?.playState === "running")
      resizeAnimation.current.finish();
    const area = slot.getBoundingClientRect();
    const rect = hostRef.current.getBoundingClientRect();
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: { left: rect.left - area.left, bottom: area.bottom - rect.bottom },
      previous: position.current,
    };
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (
      !current ||
      current.pointer !== event.pointerId ||
      !slot ||
      !hostRef.current
    )
      return;
    position.current = {
      left: clamp(
        current.from.left + event.clientX - current.x,
        slot.clientWidth - hostRef.current.offsetWidth,
      ),
      bottom: clamp(
        current.from.bottom - event.clientY + current.y,
        slot.clientHeight - hostRef.current.offsetHeight,
      ),
    };
    applyGeometry.current();
  };
  const finishDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    cancelled = false,
  ) => {
    if (drag.current?.pointer !== event.pointerId) return;
    if (cancelled) {
      position.current = drag.current.previous;
      applyGeometry.current();
    }
    drag.current = null;
  };

  const registerInside = (event: ReactPointerEvent<HTMLDivElement>) => {
    insidePointer.current.add(event.nativeEvent);
  };

  return (
    <FullViewConversationContext.Provider value={context}>
      <div
        ref={hostRef}
        data-testid="full-view-host"
        data-full-view-motion={
          crossfade ? (leaving ? "leaving" : "arriving") : undefined
        }
        data-side-pane-full-view-host={presentation}
        data-floating={isFloating ? floating : undefined}
        data-header-visible={String(showHeader)}
        onPointerEnter={isFloating && floating === "collapsed" ? () => setHovered(true) : undefined}
        onPointerLeave={isFloating ? () => setHovered(false) : undefined}
        onPointerDownCapture={isFloating ? registerInside : undefined}
        onClickCapture={
          isFloating && !isExpanded && !isMinimized
            ? (event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("[data-composer-dock] textarea")
                )
                  setFloating("expanded");
              }
            : undefined
        }
        className={
          presentation === "normal"
            ? "relative h-full w-full overflow-clip"
            : presentation === "conversation"
              ? "fixed z-40 flex flex-col"
              : "pointer-events-auto fixed z-40"
        }
      >
        {isFloating && !isMinimized && (
          <div
            data-testid="full-view-drawer"
            data-glass-layer="floating"
            className="full-view-drawer absolute inset-0 overflow-hidden rounded-panel border border-line bg-surface shadow-floating"
          >
            <div
              ref={headerRef}
              hidden={!showHeader}
              data-testid="full-view-header"
              style={{ minHeight: HEADER_HEIGHT }}
              className="flex cursor-grab touch-none select-none items-center gap-2 border-b border-line px-3 py-1 text-ui-sm text-ink active:cursor-grabbing"
              onPointerDown={beginDrag}
              onPointerMove={moveDrag}
              onPointerUp={finishDrag}
              onPointerCancel={(event) => finishDrag(event, true)}
              onLostPointerCapture={finishDrag}
            >
              <FolderGlyph
                isExpanded={false}
                className="ui-icon-16 shrink-0 text-ink-mute"
              />
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate font-semibold">
                  {conversation?.projectName || conversation?.title || "会话"}
                </span>
                {conversation?.projectName && conversation.title !== conversation.projectName && (
                  <span className="truncate border-l border-line pl-2 text-ink-mute">
                    {conversation.title}
                  </span>
                )}
              </div>
              {conversation?.running && (
                <span
                  role="status"
                  aria-label="处理中"
                  className="text-ink-mute"
                >
                  <Spinner className="ui-icon-14" />
                </span>
              )}
              <IconButton
                iconSize="compact"
                data-testid="full-view-minimize"
                aria-label="最小化聊天"
                onClick={() => {
                  restoreState.current = isExpanded ? "expanded" : "collapsed";
                  focusTarget.current = "bubble";
                  setFloating("minimized");
                }}
              >
                <MinusIcon className="ui-icon-16" />
              </IconButton>
            </div>
          </div>
        )}
        {isMinimized && (
          <IconButton
            iconSize="floating"
            data-testid="full-view-bubble"
            data-glass-layer="floating"
            aria-label="恢复聊天"
            className="absolute inset-0 z-10 rounded-pill border border-line bg-surface shadow-floating"
            onClick={() => {
              focusTarget.current = "minimize";
              setFloating(restoreState.current);
            }}
          >
            {conversation?.running ? (
              <Spinner className="ui-icon-16" />
            ) : (
              <MessageCircleIcon className="ui-icon-16" />
            )}
          </IconButton>
        )}
        <div
          data-side-pane-full-view-clip=""
          className={
            isFloating
              ? "absolute inset-x-px bottom-px top-[calc(var(--float-header)+1px)] z-10 overflow-clip " +
                (showHeader ? "rounded-b-panel" : "rounded-panel") +
                (isMinimized ? " invisible w-[var(--float-width)]" : "")
              : presentation === "normal"
                ? "relative h-full min-h-0"
                : "relative min-h-0 flex-1"
          }
          inert={isMinimized}
        >
          <div
            className={
              isFloating
                ? "absolute inset-x-0 bottom-0 h-[var(--float-pane)]"
                : "h-full"
            }
          >
            <PageVisibility.Provider value={isParentVisible && !isMinimized}>
              {children}
            </PageVisibility.Provider>
          </div>
        </div>
      </div>
    </FullViewConversationContext.Provider>
  );
}
