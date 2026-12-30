import { useContext, useEffect, useEffectEvent, useState } from "react";
import { FileDisplayIcon } from "../../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { AlertCircleIcon } from "../../../../shared/ui/file-icons/icons.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { FolderGlyph, XIcon } from "../../../../shared/ui/icons.tsx";
import {
  insidePath,
  normalizePath,
  parseRemoteProjectPath,
  pathKey,
  projectFolderPath,
} from "../../../../shared/panelPaths.ts";
import type { WorkspaceFileReference } from "../../../../shared/workspaceFileReference.ts";
import { useWorkspaceValue } from "../../ui/bindings/workspaceView.ts";
import { ConversationDocumentContext } from "./documentView.ts";

export function FileReferenceList({
  files,
  project: owner,
  remove,
}: {
  readonly files: readonly WorkspaceFileReference[];
  readonly project?: string | null;
  readonly remove?: (file: WorkspaceFileReference) => void;
}) {
  const context = useContext(ConversationDocumentContext);
  const currentProject = useWorkspaceValue((state) => state.activePath);
  const project = owner === undefined ? currentProject : owner;
  const stat = context?.fileReferences?.stat;
  const [expanded, setExpanded] = useState(false);
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const fileKey = JSON.stringify(files.map(({ path, type }) => [path, type]));
  const currentFiles = useEffectEvent(() => files);
  const isDraft = !!remove;
  useEffect(() => {
    if (!isDraft || !stat) return;
    let generation = 0;
    const refresh = () => {
      const revision = ++generation;
      for (const file of currentFiles()) {
        void stat(file.path).then(
          (entry) => update((file.type === "directory") !== entry.directory),
          () => update(true),
        );
        function update(isMissing: boolean) {
          if (revision !== generation) return;
          const key = pathKey(file.path);
          setMissing((previous) => {
            if (previous.has(key) === isMissing) return previous;
            const next = new Set(previous);
            if (isMissing) next.add(key);
            else next.delete(key);
            return next;
          });
        }
      }
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      generation++;
      window.removeEventListener("focus", refresh);
    };
  }, [fileKey, stat, isDraft]);
  if (!files.length) return null;
  const visible = expanded ? files : files.slice(0, 2);
  const root = project
    ? normalizePath(projectFolderPath(project)).replace(/\/$/, "")
    : "";
  return (
    <div
      className={`flex min-w-0 max-w-full items-center gap-1.5 ${expanded ? "flex-wrap" : ""}`}
      data-file-reference-list=""
      aria-label="文件与目录引用"
    >
      {visible.map((file) => {
        const key = pathKey(file.path);
        const directory = file.type === "directory";
        const unavailable = missing.has(key);
        const location =
          parseRemoteProjectPath(file.path)?.remotePath ?? file.path;
        const label =
          root && insidePath(root, file.path)
            ? normalizePath(file.path).slice(root.length + 1) || file.name
            : file.name;
        const title = unavailable ? `路径不可用：${location}` : location;
        return (
          <div
            key={key}
            className="flex min-h-7 min-w-0 max-w-48 items-center rounded-control border border-line bg-surface text-ui-sm"
          >
            <ActionButton
              tone="ghost"
              size="compact"
              align="start"
              labelOverflow="truncate"
              leadingIcon={
                directory ? (
                  <FolderGlyph
                    isExpanded={false}
                    className="ui-icon-16 shrink-0"
                  />
                ) : (
                  <FileDisplayIcon
                    name={resolveIconName(file.name)}
                    className="ui-icon-16 shrink-0"
                  />
                )
              }
              trailingIcon={
                unavailable && (
                  <AlertCircleIcon className="ui-icon-12 shrink-0" />
                )
              }
              data-hint={title}
              aria-disabled={!project || !context?.openPath || unavailable}
              aria-label={`${directory ? "目录" : "文件"} ${file.name}${unavailable ? "，路径不可用" : ""}`}
              className={`min-w-0 shrink! ${unavailable ? "text-warn-ink" : "text-ink-soft"}`}
              onClick={(event) => {
                if (!project || !context?.openPath || unavailable) return;
                const anchor = event.currentTarget;
                void context
                  .openPath(project, file.path, undefined, undefined, {
                    anchor,
                  })
                  .catch(async () => {
                    if (
                      !parseRemoteProjectPath(file.path) &&
                      context.fileReferences?.openInFileManager
                    ) {
                      try {
                        await context.fileReferences.openInFileManager(
                          file.path,
                          directory ? "open-directory" : "reveal",
                        );
                        return;
                      } catch {
                        // 统一在当前界面提示打开失败。
                      }
                    }
                    context.showToast?.({
                      message: `无法打开「${file.name}」`,
                      variant: "warn",
                    });
                  });
              }}
            >
              {label}
            </ActionButton>
            {remove && (
              <IconButton
                iconSize="compact"
                className="mr-0.5 shrink-0"
                aria-label={`移除 ${file.name}`}
                onClick={() => remove(file)}
              >
                <XIcon className="ui-icon-12" />
              </IconButton>
            )}
          </div>
        );
      })}
      {files.length > 2 && (
        <ActionButton
          tone="secondary"
          size="compact"
          aria-expanded={expanded}
          aria-label={
            expanded ? "收起文件引用" : `查看另外 ${files.length - 2} 项引用`
          }
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : `+${files.length - 2}`}
        </ActionButton>
      )}
    </div>
  );
}
