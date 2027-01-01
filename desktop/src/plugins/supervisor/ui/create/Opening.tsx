/** 新建 Bot 的对话刚打开：请他说说想让它做什么，下面列出最近反复做的几类。 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../../shared/ui/TextLink.tsx";
import { mainBot } from "../../bots/model.ts";
import { useLatestTalk } from "../Asks.tsx";
import { BotFace } from "../fox/BotFace.tsx";
import { useBot, useGo, useRun, useSupervisor } from "../supervisorHooks.ts";

export function CreateOpening({
  isPending = false,
}: {
  /** 会话还没接上，应用的当前会话还是别的。 */
  readonly isPending?: boolean;
}) {
  const { chat, creation } = useSupervisor();
  const { look } = useBot(mainBot);
  const { hasTalked } = useLatestTalk();
  const recent = useStore(creation.store, (state) => state.recent);
  const run = useRun();
  const go = useGo();
  useEffect(() => creation.read(), [creation]);
  if (hasTalked && !isPending) return null;
  return (
    <div className="mx-auto my-auto flex w-full max-w-md flex-col items-center gap-3 pt-12 pb-10 text-center">
      <BotFace look={look} size="settings" />
      <div className="flex flex-col gap-1">
        <p className="text-ui-lg font-semibold text-ink">想让它帮你做什么？</p>
        <p className="text-ui-base text-ink-mute">
          想到什么说什么，也可以附上文件。
        </p>
      </div>
      {recent && recent.length > 0 && (
        <section
          aria-label="最近反复做的"
          className="mt-3 flex w-full flex-col gap-1 text-left"
        >
          <h3 className="px-3 text-ui-sm text-ink-mute">最近反复做的</h3>
          {recent.map(({ id, title, seen, say }) => (
            <NavigationRow
              key={id}
              layout="compound"
              data-hint="填进输入框"
              className="min-h-11 items-center gap-3 rounded-control px-3 hover:bg-surface-hover"
              onClick={() => chat.fill(say)}
            >
              <span className="min-w-0 flex-1 truncate text-ui-base text-ink">
                {title}
              </span>
              <span className="shrink-0 text-ui-sm text-ink-mute">{seen}</span>
            </NavigationRow>
          ))}
        </section>
      )}
      <TextLink
        type="button"
        className="text-ui-sm"
        onClick={() =>
          void run(
            creation.blank().then(({ id }) => go.settings(id, "position")),
          )
        }
      >
        自己填
      </TextLink>
    </div>
  );
}
