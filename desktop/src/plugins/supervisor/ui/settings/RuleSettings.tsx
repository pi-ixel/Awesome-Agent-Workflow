/** 始终遵守的要求：一条一行，存的时候仍是一段文字。 */
import { useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { PencilIcon } from "../../../../shared/ui/icons.tsx";
import { InlineEdit } from "../InlineEdit.tsx";
import { iconClass } from "../parts.tsx";
import { useRun, useSupervisor } from "../supervisorHooks.ts";
import { AddLine, Block, RemoveAction, rowActionsClass } from "./blocks.tsx";

export function RuleSettings() {
  const { settings } = useSupervisor();
  const run = useRun();
  const saved = useStore(settings.store, (state) => state.rules);
  const rules = saved
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const [editing, setEditing] = useState<number | null>(null);
  const save = (next: readonly string[]) =>
    void run(settings.change({ rules: next.join("\n") }));
  return (
    <Block title="始终遵守的要求">
      <AddLine label="添加一条规则" onAdd={(text) => save([text, ...rules])} />
      <ul>
        {rules.map((rule, index) => (
          <li
            // 内容可能重复，位置才分得开。
            key={`${index} ${rule}`}
            className="group flex min-h-11 items-center gap-2 border-t border-line first:border-t-0"
          >
            {editing === index ? (
              <InlineEdit
                label="编辑规则"
                value={rule}
                onSave={(text) =>
                  save(
                    text
                      ? rules.map((item, at) => (at === index ? text : item))
                      : rules.filter((_, at) => at !== index),
                  )
                }
                onClose={() => setEditing(null)}
              />
            ) : (
              <>
                <NavigationRow
                  layout="compound"
                  className="min-h-10 items-center text-ui-base text-ink"
                  onClick={() => setEditing(index)}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {rule}
                  </span>
                </NavigationRow>
                <span className={rowActionsClass}>
                  <IconButton
                    iconSize="compact"
                    aria-label={`编辑 ${rule}`}
                    data-hint="编辑"
                    className={iconClass}
                    onClick={() => setEditing(index)}
                  >
                    <PencilIcon className="ui-icon-14" />
                  </IconButton>
                  <RemoveAction
                    label={rule}
                    onRemove={() => save(rules.filter((_, at) => at !== index))}
                  />
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </Block>
  );
}
