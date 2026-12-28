import { useState, useRef } from "react";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import {
  SegmentedControl,
  SettingCard,
  SettingRow,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import {
  scopes,
  type ShortcutAction,
  type Shortcuts,
} from "../shortcuts/catalog.ts";
import { chord, validKey } from "../shortcuts/keyboard.ts";
import { useWorkbenchShortcuts } from "./bindings/react.ts";

const groups = [
  { value: "common", label: "常用" },
  { value: "all", label: "全部" },
  { value: "modified", label: "已修改" },
] as const;

const common = new Set([
  "global.toggleSidebar", "global.projectSearch", "editor.find", "editor.replace",
  "editor.save", "editor.definition", "editor.implementation", "editor.references",
  "editor.format", "editor.quickFix", "editor.inlineEdit", "editor.addToChat",
]);

export function ShortcutSettings({ active }: { active: boolean }) {
  const shortcuts = useWorkbenchShortcuts();
  if (!shortcuts || !active) return null;
  const { request, filter } = shortcuts.getSnapshot();
  return <ShortcutList key={request} shortcuts={shortcuts} initial={filter} />;
}

function ShortcutList({
  shortcuts,
  initial,
}: {
  shortcuts: Shortcuts;
  initial: string;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, search] = useState(initial);
  const [group, choose] = useState<(typeof groups)[number]["value"]>(initial ? "all" : "common");
  const [recording, record] = useState(false);
  const [editing, edit] = useState("");
  const { actions, overrides } = shortcuts.getSnapshot();
  const normalized = query.toLowerCase().replaceAll(" ", "");
  const active = group === "common" && normalized ? "all" : group;
  const visible = actions.filter((action) => {
    if (active === "common" && !common.has(action.id)) return false;
    if (active === "modified" && !overrides[action.id]) return false;
    return recording && query
      ? shortcuts.keys(action.id).includes(query)
      : [
          action.title,
          action.group ?? "",
          action.id,
          scopes[action.scope],
          ...shortcuts.keys(action.id),
        ].some((text) => text.toLowerCase().includes(normalized));
  });
  return (
    <>
      <div className="flex items-center gap-2 px-4" data-shortcut-capture="">
        <div
          className="min-w-0 flex-1"
          onKeyDown={(event) => {
            if (
              !recording ||
              (event.key === "Tab" && !event.ctrlKey) ||
              event.key === "Escape"
            )
              return;
            const key = chord(event.nativeEvent);
            if (!key) return;
            event.preventDefault();
            event.stopPropagation();
            search(key);
            edit("");
          }}
        >
          <PageFilterSearch
            label="搜索快捷键"
            className="w-full"
            value={query}
            inputProps={{ ref: searchInput }}
            placeholder={
              recording ? "直接按下要查找的快捷键" : "搜索操作名称、范围或按键"
            }
            onChange={(value) => {
              search(value);
              edit("");
            }}
          />
        </div>
        <ActionButton
          tone="ghost"
          size="compact"
          type="button"
          aria-pressed={recording}
          className="aria-pressed:bg-surface-subtle"
          onClick={() => {
            record(!recording);
            search("");
            edit("");
            searchInput.current?.focus();
          }}
        >
          {recording ? "按名称搜索" : "按键搜索"}
        </ActionButton>
      </div>
      <div className="px-4">
        <SegmentedControl
          groupLabel="快捷键筛选"
          value={active}
          options={groups}
          onChange={(value) => {
            choose(value);
            edit("");
            if (value === "common") search("");
          }}
        />
      </div>
      <SettingCard label="快捷键">
        {visible.length === 0 && (
          <p className="p-4 text-ui-base text-ink-mute">
            {active === "modified" && !normalized ? "还没有修改快捷键" : "未找到匹配的操作"}
          </p>
        )}
        {visible.map((action) => {
          const { id, title, scope } = action;
          const keys = shortcuts.keys(id);
          return (
            <SettingRow
              key={id}
              label={title}
              desc={
                (id === "global.projectSearch" ? "文件树或文件" : scopes[scope]) +
                (overrides[id] ? " · 已修改" : "") +
                (shortcuts.conflicts(id, keys).length ? " · 按键冲突" : "")
              }
              footer={
                editing === id ? (
                  <EditKeys
                    action={action}
                    shortcuts={shortcuts}
                    close={() => edit("")}
                  />
                ) : undefined
              }
            >
              <ActionButton
                tone="ghost"
                size="compact"
                type="button"
                className="min-w-0 max-w-full font-mono"
                labelOverflow="wrap"
                aria-label={"编辑快捷键 " + title}
                aria-expanded={editing === id}
                onClick={() => edit(editing === id ? "" : id)}
              >
                {keys.length ? keys.join(" / ") : "添加快捷键"}
              </ActionButton>
            </SettingRow>
          );
        })}
      </SettingCard>
    </>
  );
}

function EditKeys({
  action,
  shortcuts,
  close,
}: {
  action: ShortcutAction;
  shortcuts: Shortcuts;
  close: () => void;
}) {
  const { id, title } = action;
  const current = shortcuts.keys(id);
  const [draft, setDraft] = useState<readonly string[] | undefined>(current);
  const [index, select] = useState(current.length);
  const [error, warn] = useState("");
  const keys = draft ?? action.defaults;
  const conflicts = shortcuts.conflicts(id, keys);
  const changed = keys !== current || conflicts.length > 0;
  function save() {
    try {
      shortcuts.update(id, draft, conflicts.length > 0);
      close();
    } catch (reason) {
      warn(reason instanceof Error ? reason.message : "无法保存快捷键");
    }
  }
  return (
    <div
      data-shortcut-capture=""
      className="flex w-full flex-col gap-2 rounded-control bg-surface-subtle p-3 text-ui-sm"
    >
      <div className="flex flex-wrap items-center gap-1">
        {keys.map((key, i) => (
          <ActionButton
            tone="ghost"
            size="compact"
            key={key}
            type="button"
            aria-pressed={i === index}
            className="aria-pressed:bg-base"
            onClick={() => {
              select(i);
              warn("");
            }}
          >
            {key}
          </ActionButton>
        ))}
        <ActionButton
          tone="ghost"
          size="compact"
          type="button"
          className="aria-pressed:bg-base"
          aria-pressed={index === keys.length}
          onClick={() => {
            select(keys.length);
            warn("");
          }}
        >
          新增
        </ActionButton>
        {index < keys.length && (
          <ActionButton
            tone="ghost"
            size="compact"
            type="button"

            onClick={() => {
              setDraft(keys.filter((_, i) => i !== index));
              select(keys.length - 1);
              warn("");
            }}
          >
            移除
          </ActionButton>
        )}
        <ActionButton
          tone="ghost"
          size="compact"
          type="button"

          onClick={() => {
            setDraft([]);
            select(0);
            warn("");
          }}
        >
          清除
        </ActionButton>
        <ActionButton
          tone="ghost"
          size="compact"
          type="button"

          onClick={() => {
            setDraft(undefined);
            select(action.defaults.length);
            warn("");
          }}
        >
          恢复默认
        </ActionButton>
      </div>
      <input
        className={settingsInputClass}
        aria-label={"录入快捷键 " + title}
        readOnly
        value=""
        placeholder={
          index === keys.length ? "按下新快捷键" : "按键替换 " + keys[index]
        }
        onKeyDown={(event) => {
          if ((event.key === "Tab" && !event.ctrlKey) || event.key === "Escape")
            return;
          const key = chord(event.nativeEvent);
          if (!key) return;
          event.preventDefault();
          event.stopPropagation();
          if (!validKey(key)) {
            warn("系统保留或不支持的按键，请换一个组合");
            return;
          }
          if (keys.some((value, i) => value === key && i !== index)) {
            warn("当前操作已有此按键");
            return;
          }
          const values = keys.slice();
          values[index] = key;
          setDraft(values);
          warn("");
        }}
      />
      {error && (
        <p role="alert" className="text-danger-ink">
          {error}
        </p>
      )}
      {conflicts.length > 0 && (
        <p role="status" className="text-ink">
          与{conflicts.map((other) => "「" + other.title + "」").join("、")}
          冲突，换一个按键或替换原绑定。
        </p>
      )}
      <div className="flex justify-end gap-2">
        <ActionButton
          tone="ghost"
          size="compact"
          type="button"

          onClick={close}
        >
          取消
        </ActionButton>
        <ActionButton
          tone="secondary"
          className="px-3 py-1 text-ui-sm"
          disabled={!changed || !!error}
          onClick={save}
        >
          {conflicts.length ? "替换原绑定" : "保存"}
        </ActionButton>
      </div>
    </div>
  );
}
