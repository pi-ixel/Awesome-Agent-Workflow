/** 待办关联的跟进项现在怎么样，点开直达。 */
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { BotIcon } from "../../../shared/ui/icons.tsx";
import type { TaskFollowUp } from "../types.ts";

export function TaskFollowUpMark({
  followUp,
  onOpen,
}: {
  readonly followUp: TaskFollowUp;
  readonly onOpen: (id: string) => void;
}) {
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      type="button"
      aria-label={`跟进项：${followUp.label}`}
      {...hintTooltipProps("打开跟进项")}
      leadingIcon={<BotIcon className="ui-icon-14" />}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(followUp.id);
      }}
    >
      {followUp.label}
    </ActionButton>
  );
}
