/** 一个 Bot 现在靠不靠得住：标记、判定依据、最近交付的几件，和还需要补充的信息。 */
import { useStore } from "zustand";
import { ActionButton, Badge } from "../../../../shared/ui/controls.tsx";
import type { Bot } from "../../bots/model.ts";
import {
  deliveriesOf,
  mendGoal,
  trialText,
  weakText,
} from "../../bots/standing.ts";
import { Block } from "../settings/blocks.tsx";
import { useGo, useSupervisor } from "../supervisorHooks.ts";

/** 名字后面的标记；都没有就是正式的，什么也不显示。 */
export function BotBadge({ bot }: { readonly bot: Bot }) {
  const { matters } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const weak = bot.weak ?? [];
  if (weak.length)
    return (
      <span className="flex shrink-0" data-hint={weak.map(weakText).join("\n")}>
        <Badge tone="warn" compact>
          待改进
        </Badge>
      </span>
    );
  if (!bot.isTrial) return null;
  return (
    <span className="flex shrink-0" data-hint={trialText(bot, items)}>
      <Badge compact>实习</Badge>
    </span>
  );
}

const shownCount = 5;
const dayText = (at: number) => {
  const day = new Date(at);
  return `${day.getMonth() + 1}-${day.getDate()}`;
};

/** 交付评估：凭什么是这个状态。一次通过的在「工作」页看得到，这里只列退回过的。 */
export function BotRecord({ bot }: { readonly bot: Bot }) {
  const { matters } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const deliveries = deliveriesOf(bot.id, items);
  const { weak = [] } = bot;
  // 没交付过、也没有标记的，没什么可说。
  if (!deliveries.length && !weak.length && !bot.isTrial) return null;
  const returned = deliveries.filter(({ isGood }) => !isGood);
  const good = deliveries.filter(({ isGood }) => isGood).length;
  const basis = weak.length
    ? `同一类工作累计退回 2 次即标为待改进；此后连续 ${mendGoal} 件一次通过，标记自动移除。`
    : bot.isTrial
      ? `${trialText(bot, items)}。`
      : "";
  return (
    <Block title="交付评估">
      <p className="flex items-center gap-2 text-ui-base text-ink">
        {weak.length ? (
          <BotBadge bot={bot} />
        ) : (
          <Badge compact>{bot.isTrial ? "实习" : "正式"}</Badge>
        )}
        {deliveries.length
          ? `累计交付 ${deliveries.length} 件，${good} 件一次通过`
          : "暂无交付记录"}
      </p>
      {basis && (
        <p className="mt-1.5 text-ui-sm leading-relaxed text-ink-mute">
          {basis}
        </p>
      )}
      {returned.length > 0 && (
        <ul className="mt-1.5">
          {returned.slice(0, shownCount).map(({ title, at, why }) => (
            <li
              key={`${title}-${at}`}
              className="flex items-baseline gap-3 border-t border-line py-2 text-ui-base"
            >
              <span className="w-10 shrink-0 text-ui-sm text-ink-mute tabular-nums">
                {dayText(at)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ink">{title}</span>
                {why && <span className="text-ui-sm text-ink-mute">{why}</span>}
              </span>
              <span className="shrink-0 text-ui-sm text-warn-ink">
                退回后通过
              </span>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

/** 哪类工作还不行、差在哪，最需要用户补充的是哪一项。 */
export function BotGaps({ bot }: { readonly bot: Bot }) {
  const { chat } = useSupervisor();
  const go = useGo();
  const { weak = [], wish } = bot;
  if (!weak.length && !wish) return null;
  return (
    <Block title="待完善项">
      <ul className="flex flex-col">
        {wish && (
          <li className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-ui-base text-ink">
                需要你提供：{wish.text}
              </span>
              <span className="text-ui-sm text-ink-mute">{wish.why}</span>
            </span>
            <ActionButton
              tone="secondary"
              size="compact"
              onClick={() => {
                go.thread(bot.id);
                chat.fillIn(bot.id, `${wish.text}：`);
              }}
            >
              补充信息
            </ActionButton>
          </li>
        )}
        {weak.map(({ what, why }) => (
          <li
            key={what}
            className="flex flex-col gap-0.5 border-t border-line py-2.5 first:border-t-0"
          >
            <span className="text-ui-base text-ink">待改进：{what}</span>
            <span className="text-ui-sm text-ink-mute">{why}</span>
          </li>
        ))}
      </ul>
    </Block>
  );
}
