import type { MouseEvent, ReactNode } from "react";
import { CapabilityCardEdge } from "./CapabilityCardEdge.tsx";
import { NavigationRow } from "./NavigationRow.tsx";

export function CapabilityListRow({
  name,
  icon,
  labelDetail,
  metadata,
  description,
  summary,
  actions,
  isEnabled,
  isSelected,
  density = "standard",
  disabled,
  detailsId,
  onSelect,
}: {
  name: string;
  icon: ReactNode;
  labelDetail?: ReactNode;
  metadata?: ReactNode;
  description?: string;
  summary?: ReactNode;
  actions?: ReactNode;
  isEnabled?: boolean;
  isSelected: boolean;
  density?: "standard" | "compact";
  disabled?: boolean;
  detailsId: string;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const isCompact = density === "compact";
  return (
    <li className="min-w-0">
      <article
        aria-label={name}
        className={`capability-card-motion flex min-w-0 items-center gap-2 rounded-popover border bg-surface has-[button[data-capability-detail-trigger]:enabled:hover]:bg-surface-hover ${isSelected ? "border-ink-faint" : "border-line"} ${actions ? "pr-3" : ""} ${isCompact ? "h-full" : ""}`}
      >
        {isEnabled && <CapabilityCardEdge />}
        <NavigationRow
          layout="compound"
          aria-expanded={isSelected}
          aria-controls={detailsId}
          aria-label={name}
          data-capability-detail-trigger=""
          className={`items-center justify-between gap-2 px-3 ${isCompact ? "py-1.5" : "py-2.5"}`}
          disabled={disabled}
          onClick={onSelect}
        >
          <span
            className={`capability-card-content flex min-w-0 items-center ${isCompact ? "flex-1 gap-2" : "gap-3"}`}
          >
            {icon}
            <span className={`min-w-0 ${isCompact ? "flex-1" : ""}`}>
              <span
                className={`flex min-w-0 items-baseline gap-x-2 ${isCompact ? "flex-nowrap" : "flex-wrap"}`}
              >
                <span
                  className="truncate text-ui-base font-semibold"
                  data-hint={isCompact ? name : undefined}
                >
                  {name}
                </span>
                {labelDetail && (
                  <span
                    className={`truncate text-ui-caption text-ink-mute ${isCompact ? "max-w-[45%] shrink-0" : ""}`}
                  >
                    {labelDetail}
                  </span>
                )}
              </span>
              {description && (
                <span
                  data-hint={description}
                  className="block truncate text-ui-caption text-ink-mute"
                >
                  {description}
                </span>
              )}
              {metadata}
            </span>
          </span>
          {summary}
        </NavigationRow>
        {actions}
      </article>
    </li>
  );
}
