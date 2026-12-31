import type { WorkbenchService } from "../../../workbench/service.ts";
import type { EditorContextSource } from "../../../../contracts/composer/editorContext.ts";
import { createContext } from "react";
import type { DocumentsService } from "../../../documents/service.ts";
import type { DocumentAnnotation } from "../../../documents/types.ts";

export type FileCandidates = Pick<DocumentsService, "listWorkspaceFiles" | "isActive">;

export interface ConversationDocumentView {
  readonly fileReferences: Pick<
    DocumentsService,
    "stat" | "preview" | "fileClipboard"
  > &
    Partial<Pick<DocumentsService, "openInFileManager" | "editor" | "isActive">> & {
      readonly editorContext?: EditorContextSource;
    };
  readonly assetUrl: DocumentsService["assetUrl"];
  readonly openAnnotation: (
    annotation: DocumentAnnotation,
    draft: boolean,
  ) => void | Promise<boolean>;
  readonly ownsFindShortcut: (event: KeyboardEvent) => boolean;
  readonly fileCandidates: FileCandidates;
}

export const ConversationDocumentContext = createContext<
  | (Partial<
      Pick<
        ConversationDocumentView,
        "assetUrl" | "openAnnotation" | "fileReferences"
      >
    > & {
      /** 右侧边栏看的项目；和会话所在的工作区不是一个时才给。 */
      readonly project?: string;
      readonly showToast?: WorkbenchService["showToast"];
      readonly openPath?: WorkbenchService["openPath"];
      readonly createReferenceInspector?: WorkbenchService["createReferenceInspector"];
      readonly canOpenUrl?: (url: string) => boolean;
    })
  | undefined
>(undefined);
