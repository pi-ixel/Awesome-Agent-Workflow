/** 实习期的提醒：交来的结果请他仔细看，几次都没有要改的，问他要不要放手。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { SproutIcon } from "../../../../shared/ui/icons.tsx";
import type { Bot } from "../../bots/model.ts";
import { canLetGo, isResult, trialGoal } from "../../bots/standing.ts";
import { useLatestTalk } from "../Asks.tsx";
import { useRun, useSupervisor } from "../supervisorHooks.ts";

/** Bot 的对话最后：刚交来一份、他还没说看得怎样时才有。 */
export function TrialCare({ bot }: { readonly bot: Bot }) {
  const { standing, chat, matters } = useSupervisor();
  const run = useRun();
  const items = useStore(matters.store, (state) => state.items);
  const { saidAt, reply, isRunning } = useLatestTalk();
  if (!bot.isTrial || isRunning) return null;
  if (canLetGo(bot, items))
    return (
      <Line text={`最近 ${trialGoal} 次你都没有要改的。以后放手让它做吗？`}>
        <ActionButton
          tone="primary"
          size="compact"
          onClick={() => void run(standing.letGo(bot.id))}
        >
          放手让它做
        </ActionButton>
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() => void run(standing.looked(bot.id, false))}
        >
          再带一带
        </ActionButton>
      </Line>
    );
  if (!isResult(reply) || saidAt <= (bot.trial?.at ?? 0)) return null;
  return (
    <Line text="它还在实习，这份请仔细看看">
      <ActionButton
        tone="secondary"
        size="compact"
        onClick={() => void run(standing.looked(bot.id, true))}
      >
        没问题
      </ActionButton>
      <ActionButton
        tone="secondary"
        size="compact"
        onClick={() => {
          void run(standing.looked(bot.id, false));
          chat.fill("要改的地方：");
        }}
      >
        有地方要改
      </ActionButton>
    </Line>
  );
}

function Line({
  text,
  children,
}: {
  readonly text: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label="实习"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ui-base text-ink-mute"
    >
      <span className="flex items-center gap-1.5">
        <SproutIcon aria-hidden={true} className="ui-icon-14 shrink-0" />
        {text}
      </span>
      <span className="flex items-center gap-2">{children}</span>
    </div>
  );
}

/** 已经有按钮能表态的地方，只提醒一句。 */
export function TrialNote({ bot }: { readonly bot: Bot }) {
  if (!bot.isTrial) return null;
  return (
    <p className="flex items-center gap-1.5 text-ui-base text-ink-mute">
      <SproutIcon aria-hidden={true} className="ui-icon-14 shrink-0" />
      它还在实习，这份请仔细看看，哪里不合适直接说，它会照着改自己的做法
    </p>
  );
}
