import type { FeedbackMessage } from "../../shared/ui/feedback.ts";
import type { WorkbenchService } from "./service.ts";
import type {
  PanelClosing,
  PanelTab,
  RightPanelState,
  WorkbenchUiState,
} from "./layout/types.ts";
export type { PanelClosing } from "./layout/types.ts";
import type { ComponentType, ReactNode } from "react";
import type { ContextMenuEntry } from "../../shared/ui/ContextMenu.tsx";
import type { Language } from "../../shared/i18n.ts";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { MarkdownCodeRenderer } from "../../shared/ui/markdown/codeRenderers.ts";

export interface WorkbenchAppearancePreferences {
  readonly theme: "dark" | "warm";
  readonly glassEnabled: boolean;
  readonly language: Language;
  readonly uiFontSize: number;
  readonly fileTreePosition: "left" | "right";
}

export interface WorkbenchAppearance {
  getSnapshot: () => WorkbenchAppearancePreferences;
  subscribe: (listener: () => void) => () => void;
  setTheme(theme: WorkbenchAppearancePreferences["theme"]): void;
  setGlassEnabled(enabled: boolean): void;
  setLanguage(language: Language): void;
  setUiFontSize(px: number): void;
  setFileTreePosition(position: WorkbenchAppearancePreferences["fileTreePosition"]): void;
  reset(): void;
}

export type ExitReason = "window" | "update" | "idle-update";

export interface ExitParticipant {
  readonly id: string;
  describeWork?(reason: ExitReason): string | null;
  subscribeWork?(listener: () => void): () => void;
  beforeUpdateHandoff?(version: string, startedAt: number): () => void;
  checkpoint?(): void | Promise<void>;
  flushForUpdate?(): void | Promise<void>;
  check?(): boolean | Promise<boolean>;
  prepare?(reason: ExitReason, force: boolean): void | Promise<void>;
}

export type ExitRequest =
  | {
      readonly reason: "idle-update";
      readonly version: string;
      prepareUpdate(): Promise<void>;
      handoff(): Promise<void>;
    }
  | {
      readonly reason: "window";
      readonly force: boolean;
      onAccepted(): void;
      shutdown(force: boolean): Promise<void>;
    }
  | {
      readonly reason: "update";
      readonly force: boolean;
      handoff(): Promise<void>;
    };

export interface WorkbenchExit {
  registerExit(participant: ExitParticipant): () => void;
  subscribeExitWork?(listener: () => void): () => void;
  getExitWork(reason: ExitReason): readonly string[];
  hasExitWork(reason: ExitReason): boolean;
  requestExit(request: ExitRequest): Promise<boolean>;
}

export type WindowCloseState =
  | { readonly kind: "idle" | "exiting" }
  | { readonly kind: "confirm"; readonly busy: boolean };

export interface WorkbenchWindowClose extends ReadonlySnapshot<WindowCloseState> {
  dismiss(this: void): void;
  confirm(): Promise<boolean>;
}

export interface WorkbenchWindowChrome extends ReadonlySnapshot<boolean> {
  readonly displayed?: ReadonlySnapshot<boolean>;
  minimize(this: void): void;
  toggleMaximize(this: void): void;
  requestClose(this: void): void;
}

export interface NavigationCheck {
  hasUnsaved?(read: () => PanelClosing): boolean;
  pending(): boolean;
  confirm(closing?: PanelClosing): Promise<boolean>;
  guard(action: () => void, project?: string, closing?: PanelClosing): boolean;
}

export interface WorkbenchNavigationGuard extends NavigationCheck {
  isActive(): boolean;
  register(check: NavigationCheck): () => void;
  run(action: () => void): void;
}

export interface WorkbenchLayout {
  readonly navigation: ReadonlySnapshot<WorkbenchUiState>;
  readonly panels: ReadonlySnapshot<RightPanelState>;
  readonly navigationGuard: WorkbenchNavigationGuard;
}

/** Startup inputs for reading and writing the historical flat panel format. */
export interface PanelLayoutCompatibility {
  readonly tabs: readonly ({readonly transient?: readonly string[]} & (
    | { readonly kind: string; readonly singleton: true }
    | {
        readonly kind: string;
        readonly validate: (fields: Readonly<Record<string, unknown>>) => boolean;
      }
  ))[];
  readonly toolView?: {
    readonly id: string;
    readonly read: (panel: Readonly<Record<string, unknown>>) => string | undefined;
  };
}

export interface ProjectViewProps {
  readonly project: string | null;
}

export interface WorkspaceGateProps {
  readonly children: ReactNode;
  readonly BlockingScreen: ComponentType<{
    readonly label: string;
    readonly children: ReactNode;
  }>;
}

export interface SidebarFooterProps {
  readonly badge?: {
    readonly tooltip: string;
    readonly name?: string;
    readonly avatar: string;
    readonly avatarUrl?: string;
  };
  readonly menuEntries?: readonly ContextMenuEntry[];
}

export interface PanelViewProps extends ProjectViewProps {
  readonly project: string;
  readonly tab: PanelTab | undefined;
  readonly visible: boolean;
  openPath: (path: string, line?: number, anchor?: HTMLElement) => void;
}

export interface WorkbenchLauncher {
  readonly label: string;
  readonly description: string;
  readonly Icon: ComponentType<{ className?: string }>;
  readonly order?: number;
}

export interface PanelLauncher extends WorkbenchLauncher {
  /** Global launchers may establish their own workspace/session before navigation. */
  prepareGlobalOpen?(): Promise<string | null>;
  readonly searchHint?: string;
  readonly availability?: {
    subscribe(this: void, listener: () => void): () => void;
    available(project: string): boolean;
  };
  readonly hideWhenOpen?: boolean;
  open?(project: string): void;
}

export interface PanelTabPresentation {
  readonly menuActions?: (
    project: string,
    notify?: (message: FeedbackMessage) => void,
  ) => readonly ContextMenuEntry[];
  readonly title: string;
  readonly tooltip?: string;
  readonly searchHint?: string;
  readonly typeLabel?: string;
  readonly badge?: string;
  readonly icon?: ReactNode;
}

export interface DockViewProps extends ProjectViewProps {
  readonly visible: boolean;
  readonly close: () => void;
  readonly restoreLauncherFocus?: () => void;
}

export interface WorkAreaFrame {
  /** 中间是一段对话：完整视图里收成浮窗。 */
  readonly isConversation: boolean;
}

export interface WorkbenchContributions {
  pages: {
    id: string;
    default?: boolean;
    fullView?: boolean;
    View: ComponentType<ProjectViewProps>;
  };
  headers: {
    id: string;
    View: ComponentType<{ readonly project: string }>;
    Banner?: ComponentType<HeaderBannerProps>;
  };
  collapsedHeaderActions: { id: string; View: ComponentType<ProjectViewProps> };
  exitDetails: { id: string; View: ComponentType };
  sidebar: {
    id: string;
    label: string;
    panelLabel?: string;
    default?: boolean;
    order?: number;
    keepMounted?: boolean;
    unread?: {
      readonly getCount: () => number;
      readonly subscribe: (listener: () => void) => () => void;
    };
    WorkArea?: ComponentType<{ readonly project: string | null }>;
    /**
     * WorkArea 和项目页面用同一套外框：标题写进顶栏（shared/ui/TitleBar），
     * 右侧边栏、底部面板和完整视图照常可用。看哪个项目由 navigation.borrowContext 决定。
     * 不给时只占中间，这些都不显示。
     */
    frame?: ReadonlySnapshot<WorkAreaFrame>;
    /** 右侧边栏标签上面的一行，如正在看的项目。 */
    PanelLead?: ComponentType;
    Icon: ComponentType<{ className?: string }>;
    hoverIconSrc?: string;
    View: ComponentType<{ readonly project: string | null }>;
  };
  accessGates: { id: string; View: ComponentType<WorkspaceGateProps> };
  activityRailActions: {
    id: string;
    order?: number;
    /** 带额度的入口接管用量按钮，保留跳转到通用使用统计的能力。 */
    providesUsage?: boolean;
    View: ComponentType<{ readonly openUsage?: () => void }>;
  };
  sidebarFooters: {
    id: string;
    View: ComponentType<{ Footer: ComponentType<SidebarFooterProps> }>;
  };
  startup: { id: string; shouldPlay(): boolean };
  about: { id: string; label: string; Value: ComponentType };
  panels: {
    id: string;
    View: ComponentType<PanelViewProps>;
    keepMounted?: boolean | "while-open";
    key?(identity: Pick<PanelViewProps, "project" | "tab">): string;
    launcher?: PanelLauncher;
    present?(tab: PanelTab): PanelTabPresentation | undefined;
  };
  overlays: {
    id: string;
    scope: "sidebar" | "workspace" | "window";
    View: ComponentType<{ readonly collapsed?: boolean }>;
  };
  headerIndicators: { id: string; View: ComponentType<{ readonly compact: boolean }> };
  rightHeaderIndicators: { id: string; View: ComponentType };
  helpItems: {
    id: string;
    label: string;
    Icon: ComponentType<{ className?: string }>;
    run(this: void): void;
  };
  docks: {
    id: string;
    launcher?: WorkbenchLauncher;
    View: ComponentType<DockViewProps>;
  };
  settings: {
    id: string;
    order?: number;
    label: string;
    Icon: (props: { className?: string }) => ReactNode;
    HeaderAction?: ComponentType;
    View: ComponentType<{ readonly active: boolean }>;
    group?: "basic" | "agent" | "data";
    layoutClass?: string;
  };
  settingsReset: { id: string; label: string; reset(): void };
  /** 按实际目标声明打开方式。supports 只匹配元数据，不读取文件。 */
  pathResolvers: {
    id: string;
    label: string;
    Icon?: ComponentType<{ className?: string }>;
    supports(target: NavigationTarget): boolean;
    resolve(target: NavigationTarget, project: string, line?: number): PanelTab | Promise<void>;
  };
  /** 本机及远程文件系统共用同一元数据入口，打开方式可登记多个。 */
  pathInspectors: {
    id: "filesystem";
    inspect(path: string): Promise<NavigationTarget>;
  };
  pathScopes: {
    id: string;
    associatedRoot(project: string, path: string): string | undefined;
    connectionKey?(project: string): string | undefined;
  };
  /** 按语言接管 Markdown 围栏代码块的渲染（如 ```visual 讲解图）。 */
  markdownCodeRenderers: MarkdownCodeRenderer;
}

export interface NavigationTarget {
  readonly kind: "file" | "directory" | "url";
  readonly path: string;
}

export type WorkbenchSlot = keyof WorkbenchContributions;
export type WorkbenchSnapshot = {
  readonly [Slot in WorkbenchSlot]: readonly WorkbenchContributions[Slot][];
};

export type { PageActivation, PanelTab, ProjectPanel, RightPanelState, WorkbenchUiState } from "./layout/types.ts";

export interface HeaderBannerProps {
  readonly project: string;
  readonly feedback?: Pick<WorkbenchService, "showToast" | "toasts" | "dismissToast">;
}
