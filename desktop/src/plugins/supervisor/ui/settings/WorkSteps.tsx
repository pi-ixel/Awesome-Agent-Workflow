/** 工作流程：一项工作从开始到结束怎么走，哪几步需要用户参与。 */
import { useStore } from "zustand";
import { Badge } from "../../../../shared/ui/controls.tsx";
import { workStepsOf } from "../../bots/abilities.ts";
import { mainBot } from "../../bots/model.ts";
import { needsAcceptance } from "../../ledger/ledger.ts";
import { useMainName, useSupervisor } from "../supervisorHooks.ts";
import { Block, type SectionProps } from "./blocks.tsx";

export function WorkSteps({ bot }: Pick<SectionProps, "bot">) {
  const { ledger } = useSupervisor();
  const main = useMainName();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const steps = workStepsOf(bot, {
    main,
    needsAcceptance: needsAcceptance(
      permissions,
      bot.id === mainBot ? undefined : bot.id,
    ),
  });
  return (
    <Block title="工作流程">
      <ol>
        {steps.map(({ name, about, isYours }, index) => (
          <li
            key={name}
            className="flex gap-3 border-t border-line py-2.5 text-ui-base first:border-t-0"
          >
            <span className="w-4 shrink-0 text-right text-ink-mute tabular-nums">
              {index + 1}
            </span>
            <span className="w-[5.5em] shrink-0 font-medium text-ink">
              {name}
            </span>
            <span className="min-w-0 flex-1 text-ink-soft">{about}</span>
            {isYours && (
              <span className="flex shrink-0 self-start">
                <Badge compact>需你确认</Badge>
              </span>
            )}
          </li>
        ))}
      </ol>
    </Block>
  );
}
