import { UiIcon } from "../../../shared/ui/UiIcon.tsx";
import { useSyncExternalStore, useState, useRef, useEffect, useId } from "react";
import { indexProgress, indexCaption, indexSummary, type IndexCommand } from "../../../shared/indexProgress.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { useAnchoredPopover } from "../../../shared/ui/controls/useAnchoredPopover.ts";
import { Spinner, ProgressBar } from "../../../shared/ui/controls.tsx";
import { TriangleAlertIcon } from "../../../shared/ui/icons.tsx";
import { useDocumentIndexSettings } from "../editor/workbenchBindings.ts";

export function IndexIndicator({ command, root }: { command?: IndexCommand; root?: string }) {
  const open = useDocumentIndexSettings(command);
  const current = useSyncExternalStore(indexProgress.subscribe, indexProgress.read);
  const value = indexProgress.owns(command) ? current : undefined;
  const data = value?.data;
  const phase = data?.phase;
  const warning = !!value?.issue || phase === "partial" || phase === "failed";
  const visible = warning || value?.stopping || phase === "scanning" ||
    phase === "indexing" || phase === "invalidated";
  const ratio = !value?.stopping && phase === "indexing" && data &&
    data.planned > 0 && data.indexed >= 0 && data.indexed <= data.planned;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [owner, setOwner] = useState<IndexCommand>();
  const shown = !!visible && !!owner && owner === command;
  const id = useId();
  const project = root?.split(/[\\/]/).filter(Boolean).pop() || "当前项目";
  function hide() {
    clearTimeout(timer.current);
    setOwner(undefined);
  }
  function show() {
    clearTimeout(timer.current);
    if (visible) setOwner(() => command);
  }
  function manage() {
    hide();
    open();
  }
  if (owner && !shown) setOwner(undefined);
  useAnchoredPopover(shown, trigger, panel);
  useEffect(() => {
    if (!shown) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (panel.current?.contains(document.activeElement)) trigger.current?.focus();
      hide();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", hide);
    };
  }, [shown]);
  return (
    <span className="inline-flex size-7 shrink-0 items-center justify-center"
      onMouseEnter={show}
      onMouseLeave={() => {
        if (!shown || panel.current?.contains(document.activeElement)) return;
        clearTimeout(timer.current);
        timer.current = setTimeout(hide, 180);
      }}
      onFocus={show}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) hide(); }}
    >
      {visible && value && (
        <IconButton iconSize="compact" aria-label="管理当前项目索引"
          ref={trigger} aria-controls={shown ? id : undefined} aria-expanded={shown}
          aria-description={indexCaption(value)}
          onClick={manage}>
          {warning ? <TriangleAlertIcon className="ui-icon-16 text-warn-ink" /> :
            ratio && data ? (
              <UiIcon viewBox="0 0 20 20" className="ui-icon-16 text-accent-ink" fill="none">
                <circle cx="10" cy="10" r="8" pathLength={data.planned}
                  stroke="currentColor" strokeWidth="2" transform="rotate(-90 10 10)"
                  strokeDasharray={data.indexed + " " + data.planned} />
                <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="2" opacity=".25" />
              </UiIcon>
            ) : <Spinner className="ui-icon-16 motion-reduce:animate-none" />}
        </IconButton>
      )}
      {shown && value && (
        <div ref={panel} id={id} role="group" aria-label="项目索引进度"
          popover={typeof HTMLElement.prototype.showPopover === "function" ? "manual" : undefined}
          className="fixed w-60 overflow-auto whitespace-normal rounded-popover border border-line bg-surface p-3 text-left text-ui-sm text-ink shadow-floating">
          <div className="break-all font-semibold">{project}</div>
          <div className="mt-1 text-ink-subtle">{warning ? indexSummary(value) : indexCaption(value)}</div>
          {ratio && data && <ProgressBar className="mt-3 h-1 w-full" label="已持久化文件" value={data.indexed} max={data.planned} />}
          <div className="mt-3 border-t border-line pt-2">
            <TextLink onClick={manage}>管理索引</TextLink>
          </div>
        </div>
      )}
    </span>
  );
}
