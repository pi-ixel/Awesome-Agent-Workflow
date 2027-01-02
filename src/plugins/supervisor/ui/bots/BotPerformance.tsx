/** 一个 Bot 的表现：实习到哪了、退回过什么、照你的意见改过什么，还缺什么。它手上的事和别的事项一起列在侧栏。 */
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { useBot, useSupervisor } from "../supervisorHooks.ts";
import { withName } from "../parts.tsx";
import { BotHeader } from "./BotHeader.tsx";
import { BotChanges, BotGaps, BotRecord } from "./BotStanding.tsx";

export function BotPerformance() {
  const { view } = useSupervisor();
  const botId = useStore(view, (state) => state.botId);
  const error = useStore(view, (state) => state.error);
  const bot = useBot(botId);
  return (
    <section
      aria-label={withName("", bot.name, "的表现")}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-base"
    >
      <BotHeader bot={bot} tab="performance" />
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mt-3 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto w-full max-w-3xl">
          <BotRecord bot={bot} />
          <BotGaps bot={bot} />
          <BotChanges bot={bot} />
        </div>
      </div>
    </section>
  );
}
