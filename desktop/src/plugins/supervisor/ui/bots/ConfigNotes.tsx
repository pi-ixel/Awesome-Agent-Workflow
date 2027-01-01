/** 刚才那句话改了哪些设置：看得到改成什么、点了去设置里看，不对就撤回。 */
import type { ComponentType } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { ReferenceLink } from "../../../../shared/ui/ReferenceLink.tsx";
import type { IconProps } from "../../../../shared/ui/UiIcon.tsx";
import {
  ClockIcon,
  ShieldCheckIcon,
  SkillIcon,
  TargetIcon,
  TaskListIcon,
  UndoIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  editText,
  stepChange,
  tabOf,
  type BotChange,
  type ConfigTab,
} from "../../bots/config.ts";
import { useLatestTalk } from "../Asks.tsx";
import { iconClass, withName } from "../parts.tsx";
import { useBot, useGo, useRun, useSupervisor } from "../supervisorHooks.ts";

const icons: Readonly<Record<ConfigTab, ComponentType<IconProps>>> = {
  position: TargetIcon,
  ability: SkillIcon,
  rules: TaskListIcon,
  asks: ShieldCheckIcon,
  auto: ClockIcon,
};

export function ConfigNotes({
  threadId,
  ownerId,
}: {
  readonly threadId: string;
  /** 这段对话归谁；改的是别人的，写明是谁的。 */
  readonly ownerId: string;
}) {
  const { config } = useSupervisor();
  const { saidAt } = useLatestTalk();
  const changes = useStore(config.store).filter(
    (change) =>
      saidAt > 0 && change.threadId === threadId && change.at >= saidAt,
  );
  if (!changes.length) return null;
  return (
    <ul aria-label="改了的设置" className="flex flex-col items-start gap-1">
      {[...changes].reverse().map((change) => (
        <Note
          key={change.id}
          change={change}
          isOwn={change.botId === ownerId}
        />
      ))}
    </ul>
  );
}

function Note({
  change: { id, botId, edit, undoneAt, by, basis },
  isOwn,
}: {
  readonly change: BotChange;
  readonly isOwn: boolean;
}) {
  const { config } = useSupervisor();
  const run = useRun();
  const go = useGo();
  const { name } = useBot(botId);
  const tab = tabOf(edit);
  const Icon = icons[tab];
  // 改了哪一步常常很长，单独写一行，改前改后都看得全。
  const step = stepChange(edit);
  const text = `${isOwn ? "" : withName("", name, "的")}${step ? `工作方法“${step.name}”` : editText(edit)}`;
  if (undoneAt)
    return (
      <li className="flex min-h-8 items-center gap-1.5 text-ui-base text-ink-mute">
        <Icon className="ui-icon-14 shrink-0" />
        <del>{text}</del>
        已撤回
      </li>
    );
  return (
    <li className="flex max-w-full flex-col">
      <span className="flex min-h-8 max-w-full items-center gap-1">
        <ReferenceLink
          icon={<Icon className="ui-icon-14 shrink-0" />}
          hint="在设置里打开"
          onClick={() => go.settings(botId, tab)}
        >
          {text}
        </ReferenceLink>
        <IconButton
          iconSize="compact"
          aria-label={`撤回 ${text}`}
          data-hint="撤回"
          className={iconClass}
          onClick={() => void run(config.undo(id))}
        >
          <UndoIcon className="ui-icon-14" />
        </IconButton>
      </span>
      {step && (
        <span className="pl-5 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
          {step.text}
        </span>
      )}
      {/* 它自己动手改的，说清为什么；照用户的话改的不用重复。 */}
      {by === "supervisor" && (
        <span className="pl-5 text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
          原因：{basis}
        </span>
      )}
    </li>
  );
}
