/** 一个 Bot 的页头：它是谁，和对话、工作、设置三页。 */
import type { ContextMenuEntry } from "../../../../shared/ui/ContextMenu.tsx";
import { SegmentedControl } from "../../../../shared/ui/controls/SegmentedControl.tsx";
import type { Bot } from "../../bots/model.ts";
import { BotFace } from "../fox/BotFace.tsx";
import { useGo } from "../supervisorHooks.ts";
import { BotMenu } from "./BotMenu.tsx";
import { BotBadge } from "./BotStanding.tsx";

export type BotTab = "chat" | "works" | "settings";
const tabs = [
  { value: "chat", label: "对话" },
  { value: "works", label: "工作" },
  { value: "settings", label: "设置" },
] as const;

export function BotHeader({
  bot,
  tab,
  entries,
}: {
  readonly bot: Bot;
  readonly tab: BotTab;
  /** 这一页自己的几项，排在前面。 */
  readonly entries?: readonly ContextMenuEntry[];
}) {
  const go = useGo();
  const open = {
    chat: () => go.thread(bot.id),
    works: () => go.works(bot.id),
    settings: () => go.settings(bot.id),
  };
  return (
    <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line py-1.5 pr-2 pl-5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <BotFace look={bot.look} size="small" />
        <h2 className="shrink-0 text-ui-base font-semibold text-ink">
          {bot.name}
        </h2>
        <BotBadge bot={bot} />
        <p
          className="min-w-0 truncate text-ui-sm text-ink-mute"
          data-hint={bot.duty}
        >
          {bot.duty}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <SegmentedControl
          groupLabel={bot.name}
          value={tab}
          onChange={(next) => open[next]()}
          options={tabs}
        />
        <BotMenu bot={bot} entries={entries} />
      </div>
    </header>
  );
}
