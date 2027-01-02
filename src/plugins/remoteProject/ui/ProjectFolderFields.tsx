import type { ReactNode } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { FolderGlyph, PlusIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { IconField } from "../../../shared/ui/IconField.tsx";
import { pathKey } from "../../../shared/panelPaths.ts";
import {
  basenameOf,
  formatCopyablePath,
} from "../../../shared/workspaceText.ts";

export function ProjectFolderFields({
  name,
  folders,
  device,
  isEditing,
  hideName,
  disabled,
  onNameChange,
  onFoldersChange,
  onPick,
}: {
  readonly name: string;
  readonly folders: readonly string[];
  readonly device: ReactNode;
  readonly isEditing: boolean;
  readonly hideName?: boolean;
  readonly disabled: boolean;
  readonly onNameChange: (name: string) => void;
  readonly onFoldersChange?: (folders: readonly string[]) => void;
  readonly onPick?: () => void;
}) {
  return (
    <>
      {!hideName && (
        <IconField
          kind="text"
          label="项目名称"
          icon={<FolderGlyph className="ui-icon-16" />}
          value={name}
          disabled={disabled}
          onChange={onNameChange}
        />
      )}
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 text-ui-sm text-ink-mute">
          <span>源文件夹</span>
          {device}
        </div>
        <IconField
          kind="action"
          label="添加文件夹"
          icon={<PlusIcon className="ui-icon-16" />}
          disabled={disabled}
          onClick={onPick}
        >
          <ul
            aria-label="源文件夹"
            className={`max-h-[min(240px,32dvh)] divide-y divide-line overflow-y-auto ${folders.length && onPick ? "border-b border-line" : ""}`}
          >
            {folders.map((path, index) => (
              <li
                key={pathKey(path)}
                className="flex min-h-14 items-center gap-2 border-b border-line px-3 py-2 last:border-b-0"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-raised text-ink-mute">
                  <FolderGlyph className="ui-icon-16" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-sm text-ink">
                    {basenameOf(path)}
                  </span>
                  <span
                    className="block truncate text-ui-caption text-ink-mute"
                    data-hint={formatCopyablePath(path)}
                  >
                    {formatCopyablePath(path)}
                  </span>
                </span>
                {index === 0 ? (
                  <span className="shrink-0 rounded-pill bg-raised px-2 py-1 text-ui-caption text-ink-mute">
                    主要
                  </span>
                ) : !isEditing && onFoldersChange ? (
                  <ActionButton
                    type="button"
                    tone="secondary"
                    disabled={disabled}
                    aria-label={`设 ${basenameOf(path)} 为主要目录`}
                    className="shrink-0 px-2 py-1 text-ui-sm"
                    onClick={() =>
                      onFoldersChange([
                        path,
                        ...folders.filter((_, i) => i !== index),
                      ])
                    }
                  >
                    设为主要
                  </ActionButton>
                ) : null}
                {onFoldersChange && (!isEditing || index > 0) && (
                  <IconButton
                    type="button"
                    iconSize="compact"
                    disabled={disabled}
                    aria-label={`移除 ${basenameOf(path)}`}
                    onClick={() =>
                      onFoldersChange(folders.filter((_, i) => i !== index))
                    }
                  >
                    <XIcon className="ui-icon-14" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        </IconField>
      </div>
    </>
  );
}
