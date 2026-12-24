import { WORKSPACE_FILE_MIME } from "../../../shared/workspaceFileReference.ts";
import type { DocumentsService } from "../service.ts";
import type { ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import type { FeedbackMessage } from "../../../shared/ui/feedback.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { formatCopyablePath } from "../../../shared/workspaceText.ts";
import { getRelativePath } from "./file-tree/model.ts";
import { copyTextToClipboard, getFileManagerRevealLabel } from "./file-tree/helpers.ts";
import { insidePath, isRemoteProjectPath, projectFolderPath } from "../../../shared/panelPaths.ts";

export function dropReference(composer:HTMLElement,entry:{type:"file"|"directory";name:string;path:string}){
  const dataTransfer = new DataTransfer();
  dataTransfer.setData(WORKSPACE_FILE_MIME,JSON.stringify({type:entry.type,path:entry.path,name:entry.name}));
  return !composer.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer}));
}

export function fileActions(
  documents: DocumentsService,
  root: string,
  entry: { type: "file" | "directory"; path: string; name: string },
  notify?: (message: FeedbackMessage) => void,
  deleted = false,
): ContextMenuEntry[] {
  const { path } = entry;
  const actions: ContextMenuEntry[] = [];
  if (!isRemoteProjectPath(path)) actions.push({
    id: "reveal",
    label: getFileManagerRevealLabel(),
    disabled: deleted,
    onSelect: () => {
      void documents.openInFileManager(path, "reveal").catch((error: unknown) => {
        notify?.({ message: `无法打开该条目：${describeUnknownError(error)}`, variant: "danger" });
      });
    },
  });
  actions.push(
    {
      id: "copy-absolute-path",
      label: "复制绝对路径",
      onSelect: () => void copyFilePath(formatCopyablePath(path), notify),
    },
    {
      id: "copy-relative-path",
      label: "复制相对路径",
      disabled: !insidePath(root, path),
      onSelect: () => void copyFilePath(getRelativePath(projectFolderPath(root), path), notify),
    },
  );
  const findComposer = () =>
    [...document.querySelectorAll<HTMLElement>("[data-workspace-file-drop]")]
      .find((composer) => composer.getClientRects().length);
  actions.push(
    { type: "separator" },
    {
      id: "add-to-conversation",
      label: "添加到对话框",
      disabled: deleted || !findComposer(),
      onSelect: () => {
        const composer = findComposer();
        if (!composer) return;
        dropReference(composer,entry);
      },
    },
  );
  return actions;
}

export async function copyFilePath(text: string, notify?: (message: FeedbackMessage) => void) {
  const ok = await copyTextToClipboard(text);
  notify?.({
    message: ok ? "已复制" : "复制失败",
    variant: ok ? "ok" : "danger",
    dedupeKey: "file-tree-copy",
  });
}
