import type { ReactNode, ComponentProps } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  GitBranchIcon,
  FolderGlyph,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { pathName, projectFolderPath } from "../../../shared/panelPaths.ts";

export function GitDialogHeader({
  title,
  close,
  pending,
  children,
}: {
  title: string;
  close?: () => void;
  pending?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <h2
        className="min-w-0 flex-1 truncate text-ui-lg font-semibold"
        data-hint={title}
      >
        {title}
      </h2>
      {children}
      {close && (
        <IconButton
          appearance="toolbar"
          aria-label="关闭"
          disabled={pending}
          onClick={close}
        >
          <XIcon className="ui-icon-16" />
        </IconButton>
      )}
    </div>
  );
}
export function GitConfirmationDialog(
  props: ComponentProps<typeof ConfirmationDialog>,
) {
  return (
    <ConfirmationDialog
      {...props}
      header={
        <GitDialogHeader
          title={props.title}
          close={props.onCancel}
          pending={props.cancelDisabled}
        />
      }
    />
  );
}
export function GitField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[6.2em_minmax(0,1fr)] items-center gap-2">
      <span>{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}
export function RepositoryHeading({
  project,
  branch,
}: {
  project: string;
  branch: string;
}) {
  const path = projectFolderPath(project);
  return (
    <div className="flex min-w-0 items-center gap-2 text-ui-sm">
      <FolderGlyph className="ui-icon-16 shrink-0" />
      <span className="min-w-0 flex-1 truncate" data-hint={path}>
        {pathName(path) || path}
      </span>
      <GitBranchIcon className="ui-icon-14 shrink-0" />
      <span className="max-w-[48%] truncate" data-hint={branch}>
        {branch || "分离 HEAD"}
      </span>
    </div>
  );
}
export function GitFooter({
  cancel,
  children,
  back = false,
  cancelLabel,
}: {
  cancel: () => void;
  children: ReactNode;
  back?: boolean;
  cancelLabel?: string;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-2 pt-1">
      <ActionButton size="dialog" tone="secondary" onClick={cancel}>
        {cancelLabel ?? (back ? "上一步" : "取消")}
      </ActionButton>
      {children}
    </div>
  );
}
