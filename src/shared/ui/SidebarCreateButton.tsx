import type { ComponentType } from "react";
import { ActionButton } from "./controls.tsx";

export function SidebarCreateButton({
  label,
  Icon,
  variant = "button",
  onClick,
}: {
  readonly label: string;
  readonly variant?: "button" | "navigation";
  readonly Icon: ComponentType<{ className?: string }>;
  readonly onClick: () => void;
}) {
  return (
    <ActionButton
      tone={variant === "navigation" ? "ghost" : "secondary"}
      align={variant === "navigation" ? "start" : undefined}
      aria-label={label}
      onClick={onClick}
      className={
        variant === "navigation"
          ? "min-h-9 w-full gap-2.5 overflow-hidden px-2.5 text-ui-base text-ink"
          : "min-h-10 w-full shrink-0 cursor-pointer gap-2 overflow-hidden px-2.5 text-ui-base"
      }
      leadingIcon={
        <Icon
          className={
            variant === "navigation"
              ? "ui-icon-18 shrink-0"
              : "ui-icon-16 shrink-0"
          }
        />
      }
      labelOverflow="truncate"
    >
      {label}
    </ActionButton>
  );
}
