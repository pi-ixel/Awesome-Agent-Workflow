/** 规则：每次都要守的要求，一条一行，写明是怎么来的；所有 Bot 共用的在下面。 */
import { useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import {
  ArrowUpIcon,
  PencilIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "../../../../shared/ui/icons.tsx";
import { inSettings, ruleSource } from "../../bots/config.ts";
import { fixedRules, rulesToAdd } from "../../bots/library.ts";
import { newRule, type BotRule } from "../../bots/model.ts";
import { InlineEdit } from "../InlineEdit.tsx";
import { iconClass, withName } from "../parts.tsx";
import { useSupervisor } from "../supervisorHooks.ts";
import {
  AddLine,
  Block,
  RemoveAction,
  rowActionsClass,
  useAdding,
  type SectionProps,
} from "./blocks.tsx";

export function RuleSettings({ bot, onEdit }: SectionProps) {
  const { bots } = useSupervisor();
  const all = useStore(bots.store, (state) => state.bots);
  const common = useStore(bots.store, (state) => state.common);
  const [isAdding, setAdding] = useAdding();
  const hasOthers = all.length > 1;
  const presets = rulesToAdd(
    [...bot.rules, ...common].map(({ text }) => text),
    all.flatMap(({ rules }) => rules.map(({ text }) => text)),
  );
  const add = (text: string, isCommon: boolean) =>
    onEdit({
      kind: "rule",
      ...(isCommon ? { isCommon: true as const } : {}),
      after: newRule(text, inSettings, Date.now()),
    });
  const row = (rule: BotRule, isCommon: boolean) => {
    const common = isCommon ? { isCommon: true as const } : {};
    return (
      <RuleRow
        key={rule.id}
        rule={rule}
        onSave={(text) =>
          void onEdit({
            kind: "rule",
            ...common,
            before: rule,
            ...(text
              ? { after: { ...rule, text, from: inSettings, at: Date.now() } }
              : {}),
          })
        }
        onRemove={() => void onEdit({ kind: "rule", ...common, before: rule })}
        onShare={
          hasOthers && !isCommon
            ? () =>
                void (async () => {
                  const isShared = await onEdit({
                    kind: "rule",
                    isCommon: true,
                    after: rule,
                  });
                  if (isShared) await onEdit({ kind: "rule", before: rule });
                })()
            : undefined
        }
      />
    );
  };
  return (
    <>
      <Block
        title={hasOthers ? withName("", bot.name, "的规则") : "始终遵守的要求"}
      >
        <AddLine
          label="添加一条规则"
          presets={presets}
          onAdd={(text) => void add(text, false)}
        />
        <ul>{bot.rules.map((rule) => row(rule, false))}</ul>
      </Block>
      <Block
        title={hasOthers ? "所有 Bot 共用" : "固定的"}
        action={
          hasOthers && (
            <IconButton
              iconSize="compact"
              aria-label="添加一条共用规则"
              data-hint="添加"
              aria-expanded={isAdding}
              className={iconClass}
              onClick={() => setAdding(!isAdding)}
            >
              <PlusIcon className="ui-icon-14" />
            </IconButton>
          )
        }
      >
        {isAdding && (
          <AddLine
            isAutoFocused
            label="添加一条共用规则"
            presets={presets}
            onAdd={(text) => {
              setAdding(false);
              void add(text, true);
            }}
          />
        )}
        <ul>
          {common.map((rule) => row(rule, true))}
          {fixedRules.map((text) => (
            <li
              key={text}
              data-hint="不能移除"
              className="flex min-h-11 items-center gap-2 border-t border-line text-ui-base text-ink-mute first:border-t-0"
            >
              <span className="min-w-0 flex-1">{text}</span>
              <ShieldCheckIcon className="ui-icon-14 mr-1.5 shrink-0" />
            </li>
          ))}
        </ul>
      </Block>
    </>
  );
}

function RuleRow({
  rule,
  onSave,
  onRemove,
  onShare,
}: {
  readonly rule: BotRule;
  /** 清空就是不要这条。 */
  readonly onSave: (text: string) => void;
  readonly onRemove: () => void;
  readonly onShare?: () => void;
}) {
  const [isEditing, setEditing] = useState(false);
  const source = ruleSource(rule);
  return (
    <li className="group flex min-h-11 items-center gap-2 border-t border-line first:border-t-0">
      {isEditing ? (
        <InlineEdit
          label="编辑规则"
          value={rule.text}
          onSave={onSave}
          onClose={() => setEditing(false)}
        />
      ) : (
        <>
          <NavigationRow
            layout="compound"
            className="min-h-10 flex-wrap items-center gap-x-3 text-ui-base text-ink"
            onClick={() => setEditing(true)}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {rule.text}
            </span>
            {source && (
              <span
                data-hint={source}
                className="max-w-full min-w-0 truncate text-ui-sm text-ink-mute"
              >
                {source}
              </span>
            )}
          </NavigationRow>
          <span className={rowActionsClass}>
            {onShare && (
              <IconButton
                iconSize="compact"
                aria-label={`改为所有 Bot 共用 ${rule.text}`}
                data-hint="改为所有 Bot 共用"
                className={iconClass}
                onClick={onShare}
              >
                <ArrowUpIcon className="ui-icon-14" />
              </IconButton>
            )}
            <IconButton
              iconSize="compact"
              aria-label={`编辑 ${rule.text}`}
              data-hint="编辑"
              className={iconClass}
              onClick={() => setEditing(true)}
            >
              <PencilIcon className="ui-icon-14" />
            </IconButton>
            <RemoveAction label={rule.text} onRemove={onRemove} />
          </span>
        </>
      )}
    </li>
  );
}
