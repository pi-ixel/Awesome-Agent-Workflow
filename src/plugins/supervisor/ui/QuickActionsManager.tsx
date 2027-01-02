/** 自定义快捷指令：新建、编辑、删除，或恢复默认。 */
import { useState } from "react";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import {
  settingsInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import { PencilIcon, PlusIcon, TrashIcon } from "../../../shared/ui/icons.tsx";
import type { AssistantQuickAction } from "./quickActions.ts";

interface Editing {
  readonly id?: string;
  readonly label: string;
  readonly prompt: string;
}

export function QuickActionsManager({
  actions,
  onSave,
  onRemove,
  onReset,
}: {
  readonly actions: readonly AssistantQuickAction[];
  readonly onSave: (action: Editing) => void;
  readonly onRemove: (id: string) => void;
  readonly onReset: () => void;
}) {
  const [editing, setEditing] = useState<Editing | null>(null);
  if (editing) {
    const canSave = Boolean(editing.label.trim() && editing.prompt.trim());
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex flex-col gap-1">
          <label
            htmlFor="supervisor-action-label"
            className="text-ui-xs font-medium text-ink-mute"
          >
            名称
          </label>
          <input
            id="supervisor-action-label"
            type="text"
            value={editing.label}
            placeholder="例如：研发日报 / 项目周报"
            onChange={(event) =>
              setEditing({ ...editing, label: event.target.value })
            }
            className={settingsInputClass}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label
            htmlFor="supervisor-action-prompt"
            className="text-ui-xs font-medium text-ink-mute"
          >
            提示词
          </label>
          <textarea
            id="supervisor-action-prompt"
            rows={6}
            value={editing.prompt}
            placeholder="写清输出格式、关注维度或语气要求…"
            onChange={(event) =>
              setEditing({ ...editing, prompt: event.target.value })
            }
            className={settingsTextareaClass}
          />
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => setEditing(null)}
          >
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="compact"
            disabled={!canSave}
            onClick={() => {
              onSave(editing);
              setEditing(null);
            }}
          >
            保存
          </ActionButton>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
        <ActionButton
          tone="secondary"
          size="compact"
          leadingIcon={<PlusIcon className="ui-icon-14" />}
          onClick={() => setEditing({ label: "", prompt: "" })}
        >
          新建快捷指令
        </ActionButton>
        <ActionButton tone="ghost" size="compact" onClick={onReset}>
          恢复默认
        </ActionButton>
      </div>
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
        {actions.map((item) => (
          <li
            key={item.id}
            className="flex items-start gap-2 rounded-popover border border-line bg-surface px-2.5 py-2"
          >
            <div className="min-w-0 flex-1">
              <span className="block truncate text-ui-sm font-medium text-ink">
                {item.label}
              </span>
              <p className="mt-0.5 line-clamp-2 text-ui-xs text-ink-mute">
                {item.prompt.trim()}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <IconButton
                iconSize="compact"
                aria-label={`编辑 ${item.label}`}
                data-hint="编辑"
                onClick={() =>
                  setEditing({
                    id: item.id,
                    label: item.label,
                    prompt: item.prompt,
                  })
                }
              >
                <PencilIcon className="ui-icon-14" />
              </IconButton>
              <IconButton
                iconSize="compact"
                aria-label={`删除 ${item.label}`}
                data-hint="删除"
                onClick={() => onRemove(item.id)}
              >
                <TrashIcon className="ui-icon-14" />
              </IconButton>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
