/** 还没和这个 Bot 说过话：写明它接什么活，点一下填进输入框。 */
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import type { Bot } from "../../bots/model.ts";
import { useLatestTalk } from "../Asks.tsx";
import { BotFace } from "../fox/BotFace.tsx";
import { useSupervisor } from "../supervisorHooks.ts";

export function BotIntro({
  bot,
  isPending = false,
}: {
  readonly bot: Bot;
  /** 会话还没接上，应用的当前会话还是别的。 */
  readonly isPending?: boolean;
}) {
  const { chat } = useSupervisor();
  const { hasTalked } = useLatestTalk();
  if (hasTalked && !isPending) return null;
  return (
    <div className="mx-auto my-auto flex w-full max-w-md flex-col items-center gap-3 pt-12 pb-10 text-center">
      <BotFace look={bot.look} size="settings" />
      <div className="flex flex-col gap-0.5">
        <p className="text-ui-lg font-semibold text-ink">{bot.name}</p>
        <p className="text-ui-base text-ink-mute">{bot.duty}</p>
      </div>
      {bot.takes.length > 0 && (
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          {bot.takes.map((text) => (
            <ActionButton
              key={text}
              tone="secondary"
              size="compact"
              data-hint="填进输入框"
              onClick={() => chat.fill(`${text}：`)}
            >
              {text}
            </ActionButton>
          ))}
        </div>
      )}
    </div>
  );
}
