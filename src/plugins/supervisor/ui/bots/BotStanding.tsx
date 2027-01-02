/** 一个 Bot 现在带得怎样：标记、最近交付的几件、照用户的意见改过什么，和还需要补充的信息。 */
import { useStore } from "zustand";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { SproutIcon, TriangleAlertIcon } from "../../../../shared/ui/icons.tsx";
import type { Bot } from "../../bots/model.ts";
import { deliveriesOf, mendGoal, trialHint } from "../../bots/standing.ts";
import { editText, wordless } from "../../bots/config.ts";
import { Block } from "../settings/blocks.tsx";
import { useGo, useRun, useSupervisor } from "../supervisorHooks.ts";

/** 名字后面的标记；都没有就是正式的，什么也不显示。地方小的只画图标。 */
export function BotMark({
  bot,
  isIcon = false,
}: {
  readonly bot: Bot;
  readonly isIcon?: boolean;
}) {
  const { matters } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const weak = bot.weak ?? [];
  if (!weak.length && !bot.isTrial) return null;
  const Icon = weak.length ? TriangleAlertIcon : SproutIcon;
  return (
    <span
      data-hint={
        weak.length
          ? weak
              .map(({ what, why }) => `「${what}」还做不好：${why}`)
              .join("\n")
          : trialHint(bot, items)
      }
      className={`flex shrink-0 items-center gap-1 text-ui-sm font-normal ${weak.length ? "text-warn-ink" : "text-ink-mute"}`}
    >
      <Icon aria-hidden={true} className="ui-icon-14" />
      <span className={isIcon ? "sr-only" : ""}>
        {weak.length ? "待改进" : "实习"}
      </span>
    </span>
  );
}

const shownCount = 5;
const dayText = (at: number) => {
  const day = new Date(at);
  return `${day.getMonth() + 1}-${day.getDate()}`;
};

/** 交付评估：凭什么是这个状态。只列退回过的。 */
export function BotRecord({ bot }: { readonly bot: Bot }) {
  const { matters, standing } = useSupervisor();
  const run = useRun();
  const items = useStore(matters.store, (state) => state.items);
  const deliveries = deliveriesOf(bot.id, items);
  const { weak = [] } = bot;
  // 没交付过、也没有标记的，没什么可说。
  if (!deliveries.length && !weak.length && !bot.isTrial) return null;
  const returned = deliveries.filter(({ isGood }) => !isGood);
  const good = deliveries.filter(({ isGood }) => isGood).length;
  const basis = weak.length
    ? `同一类工作累计退回 2 次即标为待改进；此后连续 ${mendGoal} 件无需返工，标记自动移除。`
    : bot.isTrial
      ? "新建的 Bot 还不了解你的习惯。请仔细查看它交付的结果并提出修改意见，它会据此调整自己的工作方法。认为可以放手时，结束实习。"
      : "";
  return (
    <Block title="交付评估">
      <div className="flex items-center gap-2 text-ui-base text-ink">
        {weak.length || bot.isTrial ? <BotMark bot={bot} /> : "正式"}
        <span aria-hidden="true" className="text-ink-ghost">
          ·
        </span>
        {deliveries.length
          ? `累计交付 ${deliveries.length} 件，${good} 件无需返工`
          : "暂无交付记录"}
        {bot.isTrial && (
          <ActionButton
            tone="secondary"
            size="compact"
            className="ml-auto"
            onClick={() => void run(standing.letGo(bot.id))}
          >
            结束实习
          </ActionButton>
        )}
      </div>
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

/** 改进记录：谁的什么意见，让它改了什么。设置里手动改的、创建时选的不算。 */
export function BotChanges({ bot }: { readonly bot: Bot }) {
  const { config } = useSupervisor();
  const changes = useStore(config.store).filter(
    ({ botId, basis, undoneAt }) =>
      botId === bot.id && !undoneAt && basis && !wordless.includes(basis),
  );
  if (!changes.length) return null;
  return (
    <Block title="改进记录">
      <ul>
        {changes.slice(0, shownCount).map(({ id, at, edit, basis, by }) => (
          <li
            key={id}
            className="flex items-baseline gap-3 border-t border-line py-2 text-ui-base first:border-t-0"
          >
            <span className="w-10 shrink-0 text-ui-sm text-ink-mute tabular-nums">
              {dayText(at)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">
              <span className="text-ink">{editText(edit)}</span>
              <span className="text-ui-sm text-ink-mute">
                {by === "supervisor" ? `原因：${basis}` : `你说：“${basis}”`}
              </span>
            </span>
          </li>
        ))}
      </ul>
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
