/** 手下有哪些 Bot、各自负责什么；新建也在这里。 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { ActionButton, ToggleSwitch } from "../../../../shared/ui/controls.tsx";
import { PlusIcon } from "../../../../shared/ui/icons.tsx";
import { inSettings } from "../../bots/config.ts";
import { mainBot, type Bot } from "../../bots/model.ts";
import { BotMenu } from "../bots/BotMenu.tsx";
import { BotBadge } from "../bots/BotStanding.tsx";
import { BotFace } from "../fox/BotFace.tsx";
import { iconClass } from "../parts.tsx";
import { useGo, useRun, useSupervisor } from "../supervisorHooks.ts";
import { Block, OpenRow, rowActionsClass } from "./blocks.tsx";
import { useDispatchHelp } from "./PositionSettings.tsx";

export function TeamSettings() {
  const { bots, creation } = useSupervisor();
  const go = useGo();
  // 新建从这里进，先看起来，点进去就不用等。
  useEffect(() => creation.read(), [creation]);
  const all = useStore(bots.store, (state) => state.bots);
  const others = all.filter(({ id }) => id !== mainBot);
  const help = useDispatchHelp();
  return (
    <Block
      title="Bot"
      help={help}
      action={
        others.length > 0 && (
          <IconButton
            iconSize="compact"
            aria-label="新建 Bot"
            data-hint="新建 Bot"
            className={iconClass}
            onClick={go.create}
          >
            <PlusIcon className="ui-icon-14" />
          </IconButton>
        )
      }
    >
      {others.length ? (
        <ul>
          {others.map((bot) => (
            <BotRow key={bot.id} bot={bot} />
          ))}
        </ul>
      ) : (
        <ActionButton
          tone="ghost"
          className="min-h-14 w-full rounded-popover! border border-dashed border-line-strong text-ui-base"
          leadingIcon={<PlusIcon className="ui-icon-16" />}
          onClick={go.create}
        >
          新建 Bot，长期负责一类工作
        </ActionButton>
      )}
    </Block>
  );
}

function BotRow({ bot }: { readonly bot: Bot }) {
  const { config } = useSupervisor();
  const run = useRun();
  const go = useGo();
  return (
    <li className="group flex items-center gap-3 border-t border-line py-2 first:border-t-0">
      <OpenRow
        className="gap-3 py-1"
        onOpen={() => go.settings(bot.id, "position")}
      >
        <BotFace look={bot.look} size="shelf" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-2 text-ui-base">
            <span className="shrink-0 font-medium text-ink">{bot.name}</span>
            <BotBadge bot={bot} />
            <span className="min-w-0 truncate text-ink-soft">{bot.duty}</span>
          </span>
          {bot.takes.length > 0 && (
            <span className="mt-0.5 text-ui-sm leading-relaxed text-ink-mute">
              负责：{bot.takes.join("、")}
            </span>
          )}
        </span>
      </OpenRow>
      <span
        data-hint={bot.isOpen ? "接受分派" : "不接受分派"}
        className="flex shrink-0"
      >
        <ToggleSwitch
          label={`${bot.name} 接受分派`}
          checked={bot.isOpen}
          onChange={(after) =>
            void run(
              config.edit(
                bot.id,
                { kind: "value", field: "isOpen", before: bot.isOpen, after },
                { basis: inSettings },
              ),
            )
          }
        />
      </span>
      <BotMenu bot={bot} className={rowActionsClass} />
    </li>
  );
}
