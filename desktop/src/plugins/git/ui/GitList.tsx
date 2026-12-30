import type { ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import { GitRowMenu } from "./GitRowMenu.tsx";
import {
  ListContext,
  empty,
  type Pair,
  type useGitFilters,
} from "./useGitFilters.ts";
import { useNarrowPanel } from "./useNarrowPanel.ts";
import {
  useId,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  FunnelIcon,
  PlusIcon,
  RefreshIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { useAnchoredPopover } from "../../../shared/ui/controls/useAnchoredPopover.ts";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";

// 只保存当前仓库的各页筛选条件。操作仍由持有读取和弹窗状态的列表负责。
export function GitListProvider({
  project,
  children,
}: {
  project: string;
  children: ReactNode;
}) {
  const { ref, narrow: compact } = useNarrowPanel(540);
  const [extra, setExtra] = useState<readonly ContextMenuEntry[]>([]);
  const [host, attach] = useState<HTMLDivElement | null>(null);
  const [filters, save] = useState({
    project,
    branches: empty,
    trees: empty,
    remote: empty,
    stash: empty,
  });
  if (filters.project !== project)
    save({
      project,
      branches: empty,
      trees: empty,
      remote: empty,
      stash: empty,
    });
  return (
    <ListContext.Provider
      value={{
        host,
        extra,
        setExtra,
        compact,
        attach,
        filters,
        change: (page, value) => save((prev) => ({ ...prev, [page]: value })),
      }}
    >
      <div
        ref={ref}
        className="@container flex h-full min-h-0 flex-col text-ui-base"
      >
        {children}
      </div>
    </ListContext.Provider>
  );
}

export function GitListSlot() {
  const attach = useContext(ListContext)?.attach;
  return <div className="contents" ref={attach} />;
}

export function GitListActions({
  label,
  refresh,
  add,
  disabled,
  inline = true,
  extra,
  before,
  after,
}: {
  extra?: readonly ContextMenuEntry[];
  before?: ReactNode;
  after?: ReactNode;
  label: string;
  refresh: () => void;
  add?: () => void;
  disabled: boolean;
  inline?: boolean;
}) {
  const scope = useContext(ListContext);
  const setExtra = inline ? scope?.setExtra : undefined;
  useLayoutEffect(() => {
    if (!extra || !setExtra) return;
    setExtra(extra);
    return () => setExtra([]);
  }, [setExtra, extra]);
  const actions = (
    <>
      {before}
      <IconButton
        appearance="toolbar"
        iconSize="compact"
        aria-label="刷新"
        data-hint="刷新"
        disabled={disabled}
        onClick={refresh}
      >
        <RefreshIcon className="ui-icon-16" />
      </IconButton>
      {add &&
        (scope?.compact && inline ? (
          <IconButton
            appearance="toolbar"
            iconSize="compact"
            aria-label={label}
            data-hint={label}
            disabled={disabled}
            onClick={add}
          >
            <PlusIcon className="ui-icon-16" />
          </IconButton>
        ) : (
          <ActionButton
            aria-label={label}
            data-hint={label}
            size="compact"
            tone="secondary"
            onClick={add}
            disabled={disabled}
            leadingIcon={<PlusIcon className="ui-icon-16" />}
          >
            {label}
          </ActionButton>
        ))}
      {after}
      {!setExtra && extra && (
        <GitRowMenu label="更多历史操作" entries={extra} />
      )}
    </>
  );
  if (scope && inline)
    return scope.host ? createPortal(actions, scope.host) : null;
  return <div className="flex justify-end gap-1 py-1">{actions}</div>;
}

export function GitListHeader({
  labels,
  columns,
  filter,
  count,
  total,
  values,
  beforeActions,
  actionsLabel = "操作",
}: {
  labels: Pair;
  beforeActions?: ReactNode;
  actionsLabel?: string;
  columns: string;
  filter: ReturnType<typeof useGitFilters>;
  count: number;
  total: number;
  values: (column: number) => string[];
}) {
  const [opened, show] = useState<number>();
  const header = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={header}
      className={
        columns +
        " sticky top-0 z-10 h-8 border-b border-line bg-surface-subtle text-ink-mute" +
        (beforeActions ? "" : " @max-[400px]:grid-cols-2")
      }
    >
      {labels.map((label, index) => (
        <Column
          key={label}
          header={header}
          label={label}
          value={filter.filters[index]!}
          count={
            index === 0
              ? filter.active
                ? count + " / " + total
                : String(total)
              : undefined
          }
          open={opened === index}
          toggle={(visible) => show(visible ? index : undefined)}
          set={(v) => filter.change(index, v)}
          values={opened === index ? values(index) : []}
        />
      ))}
      {beforeActions}
      <span
        className={
          "pr-1 text-right" + (beforeActions ? "" : " @max-[400px]:hidden")
        }
      >
        {actionsLabel}
      </span>
    </div>
  );
}

export function Column({
  placeholder,
  deferred = false,
  header,
  label,
  value,
  set,
  count,
  values,
  open,
  toggle,
}: {
  placeholder?: string;
  deferred?: boolean;
  header: RefObject<HTMLDivElement | null>;
  label: string;
  value: string;
  set: (value: string) => void;
  count?: string;
  values: string[];
  open: boolean;
  toggle: (value: boolean) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null);
  useAnchoredPopover(open, trigger, panel, {
    horizontalBoundary: header,
  });
  useLayoutEffect(() => {
    if (open) {
      input.current?.focus();
      input.current?.select();
    }
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (
        e.target instanceof Node &&
        !panel.current?.contains(e.target) &&
        !trigger.current?.contains(e.target)
      )
        toggle(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, toggle]);
  function done() {
    toggle(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const [draft, edit] = useState(value);
  const term = (deferred && open ? draft : value).trim().toLowerCase();
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="truncate" data-hint={label}>
        {label}
      </span>
      {count !== undefined && (
        <span className="shrink-0 tabular-nums">{count}</span>
      )}
      {!deferred && term && (
        <div className="flex min-w-6 items-center rounded-control bg-accent-ink/10 text-accent-ink">
          <span className="truncate pl-1 @max-[450px]:hidden" data-hint={value}>
            {value}
          </span>
          <IconButton
            aria-label={"清除" + label + "筛选"}
            iconSize="compact"
            onClick={() => set("")}
          >
            <XIcon className="ui-icon-12" />
          </IconButton>
        </div>
      )}
      <IconButton
        ref={trigger}
        className={
          "ml-auto flex shrink-0 items-center justify-center rounded-control hover:bg-hover " +
          (value.trim() || open ? "bg-selected text-ink" : "text-ink-mute")
        }
        iconSize="compact"
        aria-label={"筛选" + label}
        data-hint={deferred && value ? label + " · " + value : "筛选" + label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (deferred && !open) edit(value);
          toggle(!open);
        }}
      >
        <FunnelIcon className="ui-icon-14" />
      </IconButton>
      {open && (
        <div
          ref={panel}
          id={id}
          role="search"
          aria-label={label + "筛选"}
          popover="manual"
          className="m-0 flex w-72 flex-col gap-1 overflow-auto rounded-popover border border-line bg-surface p-2 text-ui-sm text-ink shadow-floating"
          onKeyDown={(e) => {
            if (
              !e.nativeEvent.isComposing &&
              (e.key === "Escape" ||
                (e.key === "Enter" && e.target === input.current))
            ) {
              e.stopPropagation();
              e.preventDefault();
              if (deferred && e.key === "Enter") set(draft.trim());
              done();
            }
          }}
        >
          <input
            ref={input}
            aria-label={"按" + label + "筛选"}
            placeholder={placeholder ?? "筛选" + label}
            className={dialogInputClass}
            value={deferred ? draft : value}
            onChange={(e) => (deferred ? edit : set)(e.target.value)}
          />
          <div className="min-h-0 overflow-y-auto">
            {[...new Set(values)]
              .filter((x) => x && x.toLowerCase().includes(term))
              .slice(0, 60)
              .map((x) => (
                <ActionButton
                  key={x}
                  size="compact"
                  tone="ghost"
                  align="start"
                  className="w-full"
                  labelOverflow="truncate"
                  data-hint={x}
                  onClick={() => {
                    set(x);
                    done();
                  }}
                >
                  {x}
                </ActionButton>
              ))}
          </div>
          <div className="flex shrink-0 justify-end gap-1 border-t border-line pt-1">
            <ActionButton
              size="compact"
              tone="ghost"
              onClick={() => {
                set("");
                done();
              }}
            >
              清除本列
            </ActionButton>
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => {
                if (deferred) set(draft.trim());
                done();
              }}
            >
              {deferred ? "应用" : "完成"}
            </ActionButton>
          </div>
        </div>
      )}
    </div>
  );
}
