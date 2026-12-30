/** 设置里各块共用：小标题、一行、加一条的输入框。 */
import { useState, type ReactNode } from "react";
import { ConfirmIconAction } from "../../../../shared/ui/ConfirmIconAction.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { PlusIcon, TrashIcon } from "../../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import { iconClass } from "../parts.tsx";

/** 行内的操作平时不显示，悬停、聚焦或正在确认时才出来。 */
export const rowActionsClass =
  "flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";

export function Block({
  title,
  action,
  children,
}: {
  readonly title: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="mb-6">
      <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2">
        <h3 className="text-ui-base font-semibold text-ink">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Row({
  icon,
  label,
  children,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 border-t border-line text-ui-base text-ink first:border-t-0">
      {icon && <span className="flex shrink-0 text-ink-mute">{icon}</span>}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
      {children}
    </div>
  );
}

export function RemoveAction({
  label,
  onRemove,
}: {
  readonly label: string;
  readonly onRemove: () => void;
}) {
  const [isConfirming, setConfirming] = useState(false);
  return (
    <ConfirmIconAction
      label="删除"
      confirmLabel={`确认删除 ${label}`}
      icon={<TrashIcon className="ui-icon-14" />}
      confirming={isConfirming}
      setConfirming={setConfirming}
      onConfirm={onRemove}
    />
  );
}

/** 输入框加一条：回车或点加号。 */
export function AddLine({
  label,
  onAdd,
}: {
  readonly label: string;
  readonly onAdd: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <form
      className="mb-1 flex min-h-10 items-center gap-1 rounded-popover border border-line-strong bg-surface py-1 pr-1.5 pl-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) onAdd(draft.trim());
        setDraft("");
      }}
    >
      <input
        aria-label={label}
        placeholder={label}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        className={`${composerFieldClass} flex-1`}
      />
      <IconButton
        type="submit"
        iconSize="compact"
        aria-label="添加"
        data-hint="添加"
        className={iconClass}
      >
        <PlusIcon className="ui-icon-14" />
      </IconButton>
    </form>
  );
}
