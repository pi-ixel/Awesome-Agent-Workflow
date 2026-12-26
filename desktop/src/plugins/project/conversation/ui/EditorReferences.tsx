import { useContext, useState } from "react";
import { projectFolderPath } from "../../../../shared/panelPaths.ts";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { Disclosure } from "../../../../shared/ui/Disclosure.tsx";
import { useWorkspaceService, useWorkspaceValue } from "../../ui/bindings/workspaceView.ts";
import type { EditorContext } from "../editorContext.ts";
import { ConversationDocumentContext } from "./documentView.ts";

/** 展开只读当时的原文，只有明确点击跳转才访问当前文件。 */
export function EditorReferences({ context }: { readonly context: EditorContext }) {
  const documents = useContext(ConversationDocumentContext);
  const workspace = useWorkspaceService();
  const project = useWorkspaceValue((state) => state.activePath);
  const [error, setError] = useState<string>();
  return (
    <div className="max-w-full text-ui-caption text-ink-mute">
      {context.references.map(({ path, cursor, selection }, index) => (
        <Disclosure key={index} summary={`${path} · L${cursor.line + 1}:${cursor.column + 1}`}>
          {selection && (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-control bg-surface p-2 text-ui-sm text-ink-soft">
              {selection.text}
            </pre>
          )}
          {project && documents?.openPath && (
            <ActionButton type="button" size="compact" tone="ghost" onClick={() => {
              const current = () => workspace?.getState().activePath === project;
              if (!current()) return;
              const root = projectFolderPath(project).replace(/[\\/]+$/, "");
              setError(undefined);
              void documents.openPath!(project, root + "/" + path, cursor.line + 1, current)
                .catch(() => false)
                .then((ok) => {
                  if (!ok && current()) setError(path);
                });
            }}>
              打开当前文件
            </ActionButton>
          )}
          {error === path && <span role="status">当前文件不可用</span>}
        </Disclosure>
      ))}
    </div>
  );
}
