/** 能做什么：可以开关的排在前面，一项一行带开关；改不了的紧凑列在后面，一眼看完。 */
import { ToggleSwitch } from "../../../../shared/ui/controls.tsx";
import { abilitiesOf, softNote } from "../../bots/abilities.ts";
import { hasTool, toolIds, type BotTool } from "../../bots/model.ts";
import { Block, type SectionProps } from "./blocks.tsx";

export function OptionalAbilities({ bot, onEdit }: SectionProps) {
  const note = softNote(bot);
  const toggle = (tool: BotTool, isOn: boolean) =>
    void onEdit({
      kind: "value",
      field: "tools",
      before: bot.tools,
      after: toolIds.filter((id) =>
        id === tool ? isOn : bot.tools.includes(id),
      ),
    });
  return (
    <Block title="可选能力">
      <ul>
        {abilitiesOf(bot).map(({ name, about, limit, tool }) => {
          if (!tool) return null;
          const isOn = hasTool(bot, tool);
          return (
            <li
              key={name}
              className="flex items-center border-t border-line py-2 first:border-t-0"
            >
              <span
                className={`w-[7em] shrink-0 text-ui-base font-medium ${isOn ? "text-ink" : "text-ink-mute"}`}
              >
                {name}
              </span>
              <span
                className={`min-w-0 flex-1 pr-4 text-ui-base ${isOn ? "text-ink-soft" : "text-ink-mute"}`}
              >
                {about}；{limit}
              </span>
              <ToggleSwitch
                label={name}
                checked={isOn}
                onChange={(next) => toggle(tool, next)}
              />
            </li>
          );
        })}
      </ul>
      {note && (
        <p className="mt-2 text-ui-sm leading-relaxed text-ink-mute">{note}</p>
      )}
    </Block>
  );
}

export function BasicAbilities({ bot }: Pick<SectionProps, "bot">) {
  return (
    <Block title="基本能力" help="不可单独停用。">
      <ul className="flex flex-col gap-2">
        {abilitiesOf(bot).map(
          ({ name, about, limit, tool }) =>
            !tool && (
              <li key={name} className="flex text-ui-base">
                <span className="w-[7em] shrink-0 text-ink">{name}</span>
                <span className="min-w-0 flex-1 text-ink-soft">
                  {about}；{limit}
                </span>
              </li>
            ),
        )}
      </ul>
    </Block>
  );
}
