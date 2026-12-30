import { useId } from "react";
import { hintTooltipProps } from "./controls/HintTooltip.tsx";
import { IconButton } from "./IconButton.tsx";
import { CircleHelpIcon } from "./icons.tsx";

/** 名称旁的小问号：悬停或聚焦时说明这一项是什么。 */
export function HelpHint({
  label,
  description,
}: {
  readonly label: string;
  readonly description: string;
}) {
  const hint = hintTooltipProps(description);
  const descriptionId = useId();
  return (
    <>
      <IconButton iconSize="compact"
        type="button"
        {...hint}
        aria-label={`${label}说明`}
        aria-describedby={descriptionId}
        className="inline-flex shrink-0 items-center justify-center rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink focus-visible:keyboard-focus-marker"
      >
        <CircleHelpIcon aria-hidden="true" className="ui-icon-14" />
      </IconButton>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </>
  );
}
