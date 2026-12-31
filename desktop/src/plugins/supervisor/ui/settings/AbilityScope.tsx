/** 可以使用：一项一行带开关；停用后由 Agent 自己遵守的几项写明应用不拦截。 */
import { softNote, toolTexts } from "../../bots/library.ts";
import { hasTool, toolIds, type Bot, type BotTool } from "../../bots/model.ts";
import { Block, type SectionProps } from "./blocks.tsx";
import { SwitchRow } from "./SwitchRow.tsx";

/** 开、关一项能力的那条改动。 */
export const toolEdit = (
  { tools }: Pick<Bot, "tools">,
  tool: BotTool,
  isOn: boolean,
) => ({
  kind: "value" as const,
  field: "tools" as const,
  before: tools,
  after: toolIds.filter((id) => (id === tool ? isOn : tools.includes(id))),
});

const order = Object.keys(toolTexts) as readonly BotTool[];

export function AbilityScope({ bot, onEdit }: SectionProps) {
  const note = softNote(bot);
  return (
    <Block title="可以使用">
      <ul>
        {order.map((tool) => (
          <SwitchRow
            key={tool}
            {...toolTexts[tool]}
            isOn={hasTool(bot, tool)}
            onToggle={(isOn) => void onEdit(toolEdit(bot, tool, isOn))}
          />
        ))}
      </ul>
      {note && (
        <p className="mt-2 text-ui-sm leading-relaxed text-ink-mute">{note}</p>
      )}
    </Block>
  );
}
