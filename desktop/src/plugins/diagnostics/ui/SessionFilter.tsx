import { useState } from "react";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { sessionCatalog } from "./sessionPresentation.ts";

export type SessionSelection = string | null | undefined;

export function SessionDot({ id }: { id: SessionSelection }) {
  let hash = 0;
  for (const char of id ?? "") hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span
      aria-hidden
      className="inline-block size-2 shrink-0 rounded-full bg-ink-mute"
      style={id ? { backgroundColor: `hsl(${hash % 360} 58% 49%)` } : undefined}
    />
  );
}

export function SessionFilter({
  sessions,
  current,
  selected,
  select,
}: {
  sessions: ReturnType<typeof sessionCatalog>;
  current?: string | null;
  selected: SessionSelection;
  select: (id: SessionSelection) => void;
}) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const rect = trigger?.getBoundingClientRect();
  const label = (id: SessionSelection) =>
    id === undefined
      ? "全部会话"
      : id === null
        ? "公共日志"
        : sessions.get(id)?.title || id;
  const option = (id: SessionSelection): ContextMenuEntry => ({
    id: JSON.stringify([typeof id, id]),
    label: label(id),
    radio: true,
    selected: id === selected,
    icon: id === undefined ? undefined : <SessionDot id={id} />,
    shortcut: id && sessions.get(id)?.title ? id.slice(0, 8) : undefined,
    searchText: id ?? undefined,
    isLabelSingleLine: true,
    onSelect: () => {
      select(id);
      setTrigger(null);
    },
  });
  const entries: ContextMenuEntry[] = [option(undefined), option(null)];
  if (trigger) {
    let previous: string | undefined;
    for (const [id, item] of [...sessions].sort((a, b) =>
      a[1].project.localeCompare(b[1].project),
    )) {
      if (previous !== item.project) {
        previous = item.project;
        entries.push(
          { type: "separator" },
          {
            id: "project:" + previous,
            label: previous.split(/[\\/]/).pop() || "其他会话",
            disabled: true,
            onSelect: () => {},
          },
        );
      }
      entries.push(option(id));
    }
  }
  return (
    <>
      <ActionButton
        tone="secondary"
        className="gap-2 px-3 py-1.5 text-ui-sm"
        aria-haspopup="menu"
        aria-expanded={!!trigger}
        onClick={(e) => setTrigger(trigger ? null : e.currentTarget)}
      >
        <span className="max-w-40 truncate">{label(selected)}</span>⌄
      </ActionButton>
      <ActionButton
        tone="secondary"
        className="px-3 py-1.5 text-ui-sm"
        disabled={!current}
        onClick={() => current && select(current)}
      >
        当前会话
      </ActionButton>
      {trigger && rect && (
        <ContextMenu
          entries={entries}
          placement={{ x: rect.left, y: rect.bottom + 4, side: "bottom" }}
          trigger={trigger}
          label="会话筛选"
          closing={false}
          onDismiss={() => setTrigger(null)}
          search={{
            label: "搜索会话名称或 ID",
            emptyLabel: "暂无会话",
            noMatchesLabel: "没有匹配的会话",
          }}
        />
      )}
    </>
  );
}
