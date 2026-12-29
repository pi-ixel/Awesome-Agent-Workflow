import { useState } from "react";
import {
  SegmentedControl,
  SettingRow,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { type ShortcutAction, type Shortcuts } from "../shortcuts/catalog.ts";
import { chord, validKey } from "../shortcuts/keyboard.ts";
import { useWorkbenchShortcuts } from "./bindings/react.ts";

const groups = [
  { value: "all", label: "全部" },
  { value: "modified", label: "已修改" },
] as const;

const categories = [
  "编辑",
  "查找",
  "导航",
  "代码",
  "文件",
  "Agent",
  "工作台",
] as const;

function category({
  id,
  scope,
  group,
}: ShortcutAction): (typeof categories)[number] {
  switch (id) {
    case "global.projectSearch":
    case "editor.find":
    case "editor.replace":
      return "查找";
    case "editor.goToLine":
    case "problems.source":
      return "导航";
    case "editor.completion":
    case "editor.format":
    case "editor.nextProblem":
    case "editor.previousProblem":
    case "editor.quickFix":
    case "global.problems":
      return "代码";
    case "editor.save":
    case "editor.closeTab":
    case "editor.recentTabs":
      return "文件";
    case "editor.inlineEdit":
      return "Agent";
  }
  if (group === "代码导航") return "导航";
  if (scope === "chat") return "Agent";
  if (scope === "tree") return "文件";
  return scope === "editor" ? "编辑" : "工作台";
}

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
  const [active, choose] = useState<(typeof groups)[number]["value"]>("all");
  const [editing, edit] = useState("");
  const { actions, overrides } = shortcuts.getSnapshot();
  // 只显示插件已经启用的动作，右键进入时将请求的动作和所属分类置顶。
  const visible = actions.filter(({ id }) => active === "all" || overrides[id]);
  const target = visible.find(({ id }) => id === initial);
  const first = target
    ? category(target)
    : initial === "代码导航"
      ? "导航"
      : undefined;
  const order = first
    ? [first, ...categories.filter((name) => name !== first)]
    : categories;
  if (target)
    visible.sort((a, b) => Number(b === target) - Number(a === target));
  return (
    <>
      <div className="px-4">
        <SegmentedControl
          groupLabel="快捷键筛选"
          value={active}
          options={groups}
          onChange={(value) => {
            choose(value);
            edit("");
          }}
        />
      </div>
      <div className="min-w-0 divide-y divide-line">
        {visible.length === 0 && (
          <p className="p-4 text-ui-base text-ink-mute">
            {active === "modified" ? "还没有修改快捷键" : "暂无可用操作"}
          </p>
        )}
        {order.map((name) => {
          const rows = visible.filter((action) => category(action) === name);
          if (!rows.length) return null;
          return (
            <Disclosure
              key={active + name}
              layout="row"
              defaultOpen
              summary={<span className="font-semibold text-ink">{name}</span>}
              onOpenChange={(open) => {
                if (!open && rows.some(({ id }) => editing === id)) edit("");
              }}
            >
              {rows.map((action) => {
                const { id, title } = action;
                const keys = shortcuts.keys(id);
                return (
                  <SettingRow
                    key={id}
                    density="compact"
                    label={title}
                    desc={
                      shortcuts.conflicts(id, keys).length
                        ? "按键冲突"
                        : undefined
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
            </Disclosure>
          );
        })}
      </div>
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
  const changed =
    draft === undefined ||
    keys.length !== current.length ||
    keys.some((key, index) => key !== current[index]) ||
    conflicts.length > 0;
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
