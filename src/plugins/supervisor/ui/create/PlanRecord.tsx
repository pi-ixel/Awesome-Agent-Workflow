/** 照稿子建成之后，留在当时那段对话里的一份：建了谁、当时怎么定的，能去找它。 */
import { useState } from "react";
import { useStore } from "zustand";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { ChevronRightIcon } from "../../../../shared/ui/icons.tsx";
import { plainOf, sectionsOf, type BotPlan } from "../../bots/plan.ts";
import { BotFace } from "../fox/BotFace.tsx";
import { withName } from "../parts.tsx";
import { useSupervisor } from "../supervisorHooks.ts";

export function PlanRecord({ plan }: { readonly plan: BotPlan }) {
  const { bots, openThread } = useSupervisor();
  const [isOpen, setOpen] = useState(false);
  const bot = useStore(bots.store, (state) =>
    state.bots.find(({ id }) => id === plan.botId),
  );
  return (
    <section
      aria-label={`建好的「${plan.name}」`}
      className="w-full overflow-hidden rounded-popover border border-line bg-surface"
    >
      <div className="flex items-center gap-3 pr-4">
        <NavigationRow
          layout="compound"
          aria-expanded={isOpen}
          data-hint={isOpen ? "收起" : "看当时定的稿子"}
          className="min-h-14 min-w-0 flex-1 items-center gap-3 pl-4 text-ui-base"
          onClick={() => setOpen(!isOpen)}
        >
          <BotFace look={bot?.look ?? plan.look} size="shelf" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate font-semibold text-ink">
                {plan.name}
              </span>
              <span className="shrink-0 text-ui-sm text-ink-mute">
                {bot ? "已创建" : "已删除"}
              </span>
              <ChevronRightIcon
                aria-hidden={true}
                className={`ui-icon-14 shrink-0 text-ink-mute transition-transform ${isOpen ? "rotate-90" : ""}`}
              />
            </span>
            <span className="truncate text-ui-sm text-ink-mute">
              {plan.duty}
            </span>
          </span>
        </NavigationRow>
        {bot && (
          <ActionButton
            tone="secondary"
            size="dialog"
            onClick={() => openThread(bot.id)}
          >
            {withName("去和", bot.name, "说")}
          </ActionButton>
        )}
      </div>
      {isOpen && (
        <div className="flex flex-col gap-3 border-t border-line px-6 py-4 text-ui-base leading-relaxed">
          {sectionsOf(plan).map(({ name, lines }) => (
            <section key={name} aria-label={name}>
              <h4 className="font-semibold text-ink">{name}</h4>
              <ul className="mt-1 flex flex-col gap-0.5 text-ink-soft">
                {lines.map(({ text }, index) => (
                  <li key={index} className="[overflow-wrap:anywhere]">
                    {plainOf(text)}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
