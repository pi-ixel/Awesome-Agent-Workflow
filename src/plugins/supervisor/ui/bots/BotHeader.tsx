/** 一个 Bot 的页头：它是谁，和对话、表现、设置三页。 */
import type { ContextMenuEntry } from "../../../../shared/ui/ContextMenu.tsx";
import { SegmentedControl } from "../../../../shared/ui/controls/SegmentedControl.tsx";
import { TitleBar } from "../../../../shared/ui/TitleBar.tsx";
import type { Bot } from "../../bots/model.ts";
import { BotFace } from "../fox/BotFace.tsx";
import { useGo } from "../supervisorHooks.ts";
import { BotMenu } from "./BotMenu.tsx";
import { BotMark } from "./BotStanding.tsx";
import { Reconnect } from "../Reconnect.tsx";

export type BotTab = "chat" | "performance" | "settings";
const tabs = [
  { value: "chat", label: "对话" },
  { value: "performance", label: "表现" },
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
    performance: () => go.performance(bot.id),
    settings: () => go.settings(bot.id),
  };
  return (
    <TitleBar>
      <BotFace look={bot.look} size="small" />
      <h2 className="shrink-0 text-ui-base font-semibold text-ink">
        {bot.name}
      </h2>
      <BotMark bot={bot} />
      <BotMenu bot={bot} entries={entries} />
      {tab === "chat" && <Reconnect />}
      <p
        className="min-w-0 flex-1 truncate text-ui-sm text-ink-mute"
        data-hint={bot.duty}
      >
        {bot.duty}
      </p>
      <SegmentedControl
        groupLabel={bot.name}
        value={tab}
        onChange={(next) => open[next]()}
        options={tabs}
      />
    </TitleBar>
  );
}
