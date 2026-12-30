import { ActionButton } from "../../../shared/ui/controls.tsx";
import { Callout } from "../../../shared/ui/Callout.tsx";
/** 标题栏下方的全局通知。悬停、键盘阅读、展开详情时暂停计时。 */
import {
  useContext,
  useEffect,
  useRef,
  useLayoutEffect,
  type RefObject,
} from "react";

import type { ToastItem } from "../feedback/types.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { WorkbenchContext } from "./bindings/react.ts";

function ToastEntry({
  item,
  dismiss,
  hostRef,
}: {
  readonly item: ToastItem;
  readonly dismiss: (id: number) => void;
  readonly hostRef: RefObject<HTMLDivElement | null>;
}) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (item.durationMs === 0) return;
    const host = hostRef.current;
    if (!host) return;
    const expire = () => {
      dismiss(item.id);
      item.onDismiss?.();
    };
    let remaining = item.durationMs;
    let startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(
      expire,
      remaining,
    );
    const pause = (): void => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      remaining -= Date.now() - startedAt;
    };
    const resume = (): void => {
      if (timer !== null) return;
      startedAt = Date.now();
      timer = setTimeout(expire, Math.max(0, remaining));
    };
    let hovered = host.matches(":hover");
    const sync = () => {
      if (
        hovered ||
        host.contains(document.activeElement) ||
        card.current?.querySelector("details[open]") ||
        document.hidden
      )
        pause();
      else resume();
    };
    const onEnter = () => {
      hovered = true;
      pause();
    };
    const onLeave = () => {
      hovered = false;
      sync();
    };
    const onBlur = (event: FocusEvent) => {
      if (
        !hovered &&
        !(
          event.relatedTarget instanceof Node &&
          host.contains(event.relatedTarget)
        )
      )
        sync();
    };
    const observer = new MutationObserver(sync);
    observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    document.addEventListener("visibilitychange", sync);
    host.addEventListener("pointerenter", onEnter);
    host.addEventListener("pointerleave", onLeave);
    host.addEventListener("focusin", pause);
    host.addEventListener("focusout", onBlur);
    sync();
    return () => {
      if (timer !== null) clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      host.removeEventListener("pointerenter", onEnter);
      host.removeEventListener("pointerleave", onLeave);
      host.removeEventListener("focusin", pause);
      host.removeEventListener("focusout", onBlur);
    };
  }, [item, dismiss, hostRef]);

  return (
    <div
      ref={card}
      className="toast-in pointer-events-auto min-h-0 w-full overflow-y-auto rounded-popover shadow-floating"
      data-feedback-tone={item.variant}
    >
      <Callout
        floating
        role={item.variant === "danger" ? "alert" : "status"}
        tone={item.variant === "info" ? "neutral" : item.variant}
        title={
          <span className={item.summary || item.details ? "block text-ui-base font-semibold" : "block font-semibold"}>
            {item.message}
            {item.count > 1 && (
              <span className="ml-2 tabular-nums">× {item.count}</span>
            )}
          </span>
        }
        details={item.details}
        dismissLabel={item.dismissLabel}
        onDismiss={() => {
          dismiss(item.id);
          item.onDismiss?.();
        }}
        actions={
          item.action && (
            <ActionButton
              tone="ghost"
              size="compact"
              onClick={() => {
                dismiss(item.id);
                item.action?.run();
              }}
            >
              {item.action.label}
            </ActionButton>
          )
        }
      >
        {item.summary && <div className="line-clamp-2">{item.summary}</div>}
      </Callout>
    </div>
  );
}

const noToasts: readonly ToastItem[] = [];

/** 挂在应用根：无条目时零占位。 */
export function ToastHost() {
  const workbench = useContext(WorkbenchContext);
  const items = useRegisteredSnapshot(
    workbench?.toasts,
    (state) => state?.items ?? noToasts,
  );
  const hostRef = useRef<HTMLDivElement | null>(null);
  const positions = useRef(new Map<Element, number>());
  useLayoutEffect(() => {
    const next = new Map<Element, number>();
    for (const node of Array.from(hostRef.current?.children ?? [])) {
      const top = (node as HTMLElement).offsetTop;
      next.set(node, top);
      const previous = positions.current.get(node);
      if (
        previous !== undefined &&
        previous !== top &&
        node.animate &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        node.animate(
          [
            { transform: `translateY(${previous - top}px)` },
            { transform: "translateY(0)" },
          ],
          { duration: 180, easing: "ease-out" },
        );
      }
    }
    positions.current = next;
  }, [items]);
  if (!workbench || items.length === 0) {
    return null;
  }
  return (
    <div
      ref={hostRef}
      data-toast-host=""
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[60px] z-[110] mx-auto flex max-h-[calc(100dvh-4.5rem)] w-[min(480px,calc(100%-2rem))] flex-col gap-2"
    >
      {items.map((item) => (
        <ToastEntry
          key={item.renderId}
          item={item}
          dismiss={workbench.dismissToast}
          hostRef={hostRef}
        />
      ))}
    </div>
  );
}
