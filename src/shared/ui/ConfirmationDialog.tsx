import { useId, type ReactNode } from "react";
import { ActionButton } from "./controls.tsx";
import { ModalShell } from "./ModalShell.tsx";

export function ConfirmationDialog({
  label,
  role,
  title,
  header,
  cancelLabel = "取消",
  confirmLabel,
  tone = "danger",
  cancelDisabled,
  confirmDisabled,
  onCancel,
  onConfirm,
  children,
}: {
  readonly label: string;
  readonly role?: "dialog" | "alertdialog";
  readonly title: string;
  readonly header?: ReactNode;
  readonly cancelLabel?: string;
  readonly confirmLabel: string;
  readonly tone?: "danger" | "neutral";
  readonly cancelDisabled?: boolean;
  readonly confirmDisabled?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly children: ReactNode;
}) {
  const descriptionId = useId();
  const buttonStyle = header
    ? { size: "dialog" as const }
    : { className: "px-3 py-1.5 text-sm whitespace-nowrap" };
  return (
    <ModalShell
      label={label}
      role={role}
      descriptionId={descriptionId}
      size={header ? "dialog" : "default"}
      onDismiss={() => {
        if (!cancelDisabled) onCancel();
      }}
    >
      <div className="flex flex-col gap-4 p-5">
        {header ?? (
          <h2 className="text-ui-lg font-semibold text-ink">{title}</h2>
        )}
        <div
          id={descriptionId}
          className={
            header
              ? "space-y-3 break-all text-ui-sm text-ink-soft"
              : "space-y-3 text-sm leading-relaxed text-ink-soft"
          }
        >
          {children}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <ActionButton
            tone="secondary"
            type="button"
            autoFocus
            disabled={cancelDisabled}
            onClick={onCancel}
            {...buttonStyle}
          >
            {cancelLabel}
          </ActionButton>
          <ActionButton
            tone={tone === "danger" ? "danger" : "primary"}
            onClick={onConfirm}
            disabled={confirmDisabled}
            {...buttonStyle}
          >
            {confirmLabel}
          </ActionButton>
        </div>
      </div>
    </ModalShell>
  );
}
