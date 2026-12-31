import { inAutoInstallWindow, untilNextMinute } from "../updater/updates.ts";
import {
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { UpdateManifest } from "../../host/types.ts";
import type { UpdatesService } from "../service.ts";
import { ReleaseNotes } from "./UpdateReleaseNotes.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { ArrowDownToLineIcon } from "../../../shared/ui/icons.tsx";

const reminderKey = "aaw-desktop/last-update-reminder";

export function UpdateCard({
  manual,
  autoInstall,
  release,
  currentVersion,
  openExternal,
  actions,
  installing,
  feedback,
  dismiss,
}: {
  manual: boolean;
  autoInstall: boolean;
  release: UpdateManifest;
  currentVersion: string;
  openExternal: UpdatesService["openExternal"];
  actions: ReactNode;
  installing: boolean;
  feedback: ReactNode;
  dismiss: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const version = release.version;
  useEffect(() => {
    if (manual) {
      localStorage.setItem(reminderKey, version);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      if (localStorage.getItem(reminderKey) === version || !document.hasFocus())
        return;
      if (autoInstall && inAutoInstallWindow()) {
        timer = setTimeout(check, untilNextMinute());
        return;
      }
      localStorage.setItem(reminderKey, version);
      setAutomatic(true);
    };
    check();
    const hide = () => setAutomatic(false);
    window.addEventListener("blur", hide);
    window.addEventListener("focus", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", hide);
      window.removeEventListener("focus", check);
    };
  }, [manual, autoInstall, version]);
  const visible = manual || automatic;
  const card = useRef<HTMLElement>(null);
  const [hover, setHover] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const remaining = useRef(30000);
  const previousHeight = useRef(0);
  const resize = (next: boolean) => {
    previousHeight.current = card.current?.offsetHeight ?? 0;
    setExpanded(next);
  };
  useLayoutEffect(() => {
    const node = card.current;
    const from = previousHeight.current;
    previousHeight.current = 0;
    if (
      !from ||
      !node?.animate ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    node.animate(
      [{ height: from + "px" }, { height: node.offsetHeight + "px" }],
      { duration: 200, easing: "ease" },
    );
  }, [expanded]);
  const finish = () => {
    setAutomatic(false);
    setExpanded(false);
    dismiss();
  };
  const close = () => {
    if (installing) return;
    const node = card.current;
    if (
      !node?.animate ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return finish();
    const exit = node.animate(
      [{ opacity: 1 }, { opacity: 0, transform: "translateY(-8px)" }],
      { duration: 140, easing: "ease-in", fill: "forwards" },
    );
    exit.onfinish = () => {
      if (node.isConnected) finish();
    };
  };
  const dismissCurrent = useEffectEvent(close);
  useEffect(() => {
    if (!visible) return;
    const sync = () =>
      setBlocked(!!document.querySelector("[data-modal-layer]"));
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    sync();
    const outside = (event: PointerEvent) => {
      if (!card.current?.contains(event.target as Node) && !blocked && expanded)
        resize(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (!blocked && event.key === "Escape" && !event.defaultPrevented)
        dismissCurrent();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [visible, blocked, expanded]);
  useEffect(() => {
    if (!automatic || manual || expanded || hover || blocked) return;
    const start = performance.now();
    const timer = setTimeout(() => dismissCurrent(), remaining.current);
    return () => {
      remaining.current -= performance.now() - start;
      clearTimeout(timer);
    };
  }, [automatic, manual, expanded, hover, blocked]);
  if (!visible) return null;
  const summary = release.notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"))
    ?.replace(/^[-*+]\s+/, "");
  return (
    <section
      ref={card}
      style={blocked ? { display: "none" } : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      aria-label="Desktop 更新"
      data-glass-layer="floating"
      className="update-card fixed z-30 flex flex-col gap-2 rounded-panel border border-line bg-surface p-4 text-ui-sm text-ink shadow-floating"
    >
      <header className="flex items-center gap-2">
        <ArrowDownToLineIcon className="ui-icon-16 text-ok-ink" />
        <strong>新版本已就绪</strong>
        <span className="text-ink-mute">v{release.version}</span>
      </header>
      {expanded ? (
        <div className="min-h-0 overflow-auto overscroll-contain">
          <p className="text-ink-mute">
            v{currentVersion} → v{release.version}
            {release.size
              ? " · " + (release.size / 1048576).toFixed(1) + " MB"
              : ""}
          </p>
          <ReleaseNotes release={release} openExternal={openExternal} />
        </div>
      ) : (
        <p className="line-clamp-2 text-ink-soft [overflow-wrap:anywhere]">
          {summary || "更新已准备好，重启后生效。"}
        </p>
      )}
      {feedback}
      <footer className="flex flex-wrap items-center justify-end gap-2">
        <TextLink
          className="mr-auto"
          aria-expanded={expanded}
          onClick={() => resize(!expanded)}
        >
          {expanded ? "收起详情" : "查看更新详情"}
        </TextLink>
        <ActionButton
          tone="secondary"
          type="button"
          disabled={installing}
          className="px-3 py-1.5 text-sm whitespace-nowrap"
          onClick={close}
        >
          稍后更新
        </ActionButton>
        {actions}
      </footer>
    </section>
  );
}
