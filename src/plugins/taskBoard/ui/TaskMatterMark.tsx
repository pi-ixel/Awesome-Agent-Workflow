/** 待办关联的事项现在怎么样，点开直达。 */
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { BotIcon } from "../../../shared/ui/icons.tsx";
import type { TaskMatter } from "../types.ts";

export function TaskMatterMark({
  matter,
  onOpen,
}: {
  readonly matter: TaskMatter;
  readonly onOpen: (id: string) => void;
}) {
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      type="button"
      aria-label={`事项：${matter.label}`}
      {...hintTooltipProps("打开事项")}
      leadingIcon={<BotIcon className="ui-icon-14" />}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(matter.id);
      }}
    >
      {matter.label}
    </ActionButton>
  );
}
