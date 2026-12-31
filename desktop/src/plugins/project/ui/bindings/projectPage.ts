import type { WorkbenchUiState } from "../../../workbench/types.ts";
import { projectConversationPageId } from "../../workspace/pageIds.ts";

export interface ProjectPage {
  readonly contextPath: string | null;
  readonly conversationPage: boolean;
  readonly overlayOpen: boolean;
}

export const emptyProjectPage: ProjectPage = {
  contextPath: null,
  conversationPage: false,
  overlayOpen: false,
};

export function projectPageOf(state: WorkbenchUiState): ProjectPage {
  // 插件页面借用共用面板时，项目界面还停在原来那页。
  const { contextPath, viewId } = state.borrowed ?? state;
  return Object.freeze({
    contextPath,
    conversationPage: viewId === projectConversationPageId,
    overlayOpen: state.overlay !== null,
  });
}
