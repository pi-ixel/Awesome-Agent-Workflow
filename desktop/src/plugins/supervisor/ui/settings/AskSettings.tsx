/** 需要用户确认的事项：列在里面的先问他，没列的由它自己定。 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { useAnchoredPopover } from "../../../../shared/ui/controls/useAnchoredPopover.ts";
import type { IconProps } from "../../../../shared/ui/UiIcon.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import {
  ArrowUpIcon,
  CheckIcon,
  CodeIcon,
  DatabaseIcon,
  HandIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  PuzzleIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  XIcon,
} from "../../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import {
  asksOf,
  commonAsks,
  fixedAsks,
  isUsable,
  type Permission,
} from "../../ledger/ledger.ts";
import { iconClass, ProjectTag } from "../parts.tsx";
import { useRun, useSupervisor } from "../supervisorHooks.ts";
import { Block, RemoveAction, rowActionsClass } from "./blocks.tsx";

const icons: Readonly<Record<string, ComponentType<IconProps>>> = {
  功能取舍: SparklesIcon,
  结果验收: CheckIcon,
  代码写法: CodeIcon,
  命名: PencilIcon,
  修改接口: PlugIcon,
  修改表结构: DatabaseIcon,
  安装依赖: PuzzleIcon,
  修改配置: SlidersHorizontalIcon,
  升级版本: ArrowUpIcon,
};

const tagClass =
  "inline-flex min-h-8 max-w-full items-center rounded-control border bg-base text-ui-caption";

export function AskSettings() {
  const { ledger } = useSupervisor();
  const run = useRun();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const asks = asksOf(permissions);
  const allowed = permissions.filter((item) => !item.isAsk && isUsable(item));
  const has = (action: string) =>
    fixedAsks.some((fixed) => fixed === action) ||
    asks.some((item) => item.action === action);
  const add = (action: string) => {
    if (action && !has(action))
      void run(ledger.allow({ action, isAsk: true, project: null }));
  };
  return (
    <>
      <Block title="需要你确认的事项">
        <div className="relative flex flex-wrap items-center gap-2 rounded-popover border border-line-strong bg-surface p-3">
          <span
            className={`${tagClass} gap-1.5 border-line px-2.5 text-ink-mute`}
            data-hint="始终先问你"
          >
            <ShieldCheckIcon className="ui-icon-14 shrink-0" />
            {fixedAsks.join("、")}
          </span>
          {asks.map((item) => (
            <Tag
              key={item.id}
              item={item}
              onRename={(action) => {
                if (action && !has(action))
                  void run(ledger.rename(item.id, action));
              }}
              onRemove={() => void run(ledger.revoke(item.id))}
            />
          ))}
          <AddTag
            options={commonAsks.filter((action) => !has(action))}
            onAdd={add}
          />
        </div>
      </Block>
      {allowed.length > 0 && (
        <Block title="已允许的操作">
          <ul>
            {allowed.map((item) => (
              <li
                key={item.id}
                className="group flex min-h-11 items-center gap-2 border-t border-line text-ui-base text-ink first:border-t-0"
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {item.action}
                    {item.isOnce ? "（只这一次）" : ""}
                  </span>
                  {item.project !== null && <ProjectTag path={item.project} />}
                </span>
                <span className={rowActionsClass}>
                  <RemoveAction
                    label={item.action}
                    onRemove={() => void run(ledger.revoke(item.id))}
                  />
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}
    </>
  );
}

function Tag({
  item: { action, reason },
  onRename,
  onRemove,
}: {
  readonly item: Permission;
  readonly onRename: (action: string) => void;
  readonly onRemove: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [isRemoving, setRemoving] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const Icon = icons[action] ?? HandIcon;
  useEffect(() => {
    if (!isRemoving) return;
    const cancel = (event: PointerEvent | globalThis.KeyboardEvent) => {
      if (
        event instanceof PointerEvent
          ? !box.current?.contains(event.target as Node)
          : event.key === "Escape"
      )
        setRemoving(false);
    };
    document.addEventListener("pointerdown", cancel);
    document.addEventListener("keydown", cancel);
    return () => {
      document.removeEventListener("pointerdown", cancel);
      document.removeEventListener("keydown", cancel);
    };
  }, [isRemoving]);
  if (draft !== null)
    return (
      <span className={`${tagClass} border-line-strong px-2.5`}>
        <input
          autoFocus
          aria-label={`编辑 ${action}`}
          value={draft}
          size={Math.max(4, draft.length * 2)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            onRename(draft.trim());
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setDraft(null);
          }}
          className={composerFieldClass}
        />
      </span>
    );
  return (
    <span
      ref={box}
      role="group"
      aria-label={action}
      className={`${tagClass} border-line-strong text-ink hover:border-ink-ghost`}
    >
      <ActionButton
        tone="ghost"
        size="compact"
        aria-label={`编辑 ${action}`}
        data-hint={reason || "编辑"}
        labelOverflow="truncate"
        leadingIcon={
          <Icon className="ui-icon-14 shrink-0 text-skill-reference-lilac" />
        }
        className="min-w-0 shrink!"
        onClick={() => setDraft(action)}
      >
        {action}
      </ActionButton>
      {isRemoving ? (
        <ActionButton
          tone="danger-solid"
          aria-label={`确认移除 ${action}`}
          className="mr-1 px-2 py-0.5 text-ui-sm"
          onClick={onRemove}
        >
          确认
        </ActionButton>
      ) : (
        <IconButton
          iconSize="compact"
          aria-label={`移除 ${action}`}
          data-hint="移除"
          className={iconClass}
          onClick={() => setRemoving(true)}
        >
          <XIcon className="ui-icon-12" />
        </IconButton>
      )}
    </span>
  );
}

/** 点进来列出常见的几类，打字会跟着筛，也能写自己的。 */
function AddTag({
  options,
  onAdd,
}: {
  readonly options: readonly string[];
  readonly onAdd: (action: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [isOpen, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLFormElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const shown = options.filter((action) => action.includes(draft.trim()));
  const isShown = isOpen && shown.length > 0;
  useAnchoredPopover(isShown, box, list, { align: "start" });
  const add = (action: string) => {
    onAdd(action);
    setDraft("");
    setActive(-1);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((at) => (at + step + shown.length) % (shown.length || 1));
    } else if (event.key === "Escape") setOpen(false);
  };
  return (
    <form
      ref={box}
      className="flex min-w-36 flex-1 items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        add(shown[active] ?? draft.trim());
      }}
    >
      <input
        role="combobox"
        aria-label="添加需要确认的事项"
        aria-expanded={isShown}
        aria-controls={listId}
        aria-activedescendant={
          isShown && active >= 0 ? `${listId}-${active}` : undefined
        }
        placeholder="添加"
        autoComplete="off"
        value={draft}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setDraft(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className={`${composerFieldClass} min-h-8 flex-1 px-1.5 text-ui-caption`}
      />
      <IconButton
        type="submit"
        iconSize="compact"
        aria-label="添加"
        data-hint="添加"
        className={iconClass}
      >
        <PlusIcon className="ui-icon-14" />
      </IconButton>
      {isShown &&
        createPortal(
          <ul
            ref={list}
            id={listId}
            role="listbox"
            popover="manual"
            aria-label="常用"
            className="selection-popup overflow-y-auto rounded-popover border border-line bg-menu p-1 shadow-floating"
          >
            {shown.map((action, index) => {
              const Icon = icons[action] ?? HandIcon;
              return (
                <li
                  key={action}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === active}
                  className={`flex min-h-8 cursor-pointer items-center gap-2 rounded-control px-2.5 text-ui-caption text-ink hover:bg-surface-hover ${index === active ? "bg-surface-hover" : ""}`}
                  // 先于输入框失焦，点了才算数。
                  onPointerDown={(event) => {
                    event.preventDefault();
                    add(action);
                  }}
                >
                  <Icon className="ui-icon-14 shrink-0 text-ink-mute" />
                  {action}
                </li>
              );
            })}
          </ul>,
          document.body,
        )}
    </form>
  );
}
