/** 右边看的一份内容：上面是名称和几个操作，下面是全文。 */
import type { ReactNode } from "react";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { XIcon } from "../../../shared/ui/icons.tsx";
import { iconClass } from "./parts.tsx";

export function DocPanel({
  name,
  hint,
  icon,
  note,
  actions,
  onClose,
  children,
}: {
  readonly name: string;
  readonly hint?: string;
  readonly icon?: ReactNode;
  readonly note?: string;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={name}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex min-h-11 shrink-0 items-center gap-0.5 border-b border-line pr-2 pl-4">
        {icon && <span className="mr-1.5 shrink-0">{icon}</span>}
        <h2
          className="min-w-0 text-ui-base font-semibold text-ink"
          {...(hint ? hintTooltipProps(hint) : {})}
        >
          <span className="block truncate">{name}</span>
        </h2>
        <span className="mr-auto ml-2 shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {note}
        </span>
        {actions}
        <IconButton
          iconSize="compact"
          aria-label="关闭"
          data-hint="关闭"
          className={iconClass}
          onClick={onClose}
        >
          <XIcon className="ui-icon-14" />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-7">
        {children}
      </div>
    </section>
  );
}
