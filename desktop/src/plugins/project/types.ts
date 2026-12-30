import type { ComponentType } from "react";
import type { RuntimePreparationEvent } from "../agentRuntime/types.ts";

/**
 * 给项目会话的输入框和小狐狸换一身打扮。只影响观感：没人登记时就是平常的样子，
 * 坏了也只是不显示。穿着时输入区带上 `data-composer-costume="<id>"`，在这个范围里
 * 可以改小狐狸的配色（`--color-pet-*`）和静态头饰的位置（`--pet-hat-*`）。
 */
export interface ComposerCostume {
  readonly id: string;
  /** 放在平时的提示文字前面。 */
  readonly greeting: string;
  readonly hat: PetHat;
  /** 敲键盘时多飘出来的小片，颜色取 `--color-pet-fx-piece` 和 `--color-pet-fx-piece-alt`。 */
  readonly particle: "flake" | "confetti";
  /** 挂在输入框上沿。 */
  readonly Garland: ComponentType<{ readonly isRunning: boolean }>;
}

/** 戴在两耳之间的头饰，按 96×104 的角色画幅对齐。 */
export interface PetHat {
  readonly src: string;
  /** 相对头顶落点的偏移。 */
  readonly dx: number;
  readonly dy: number;
  /** 图片横向哪一处对准落点，0 到 1。 */
  readonly pivotX: number;
  /** 另外转多少度。 */
  readonly tilt: number;
}

export interface DraftConflict {
  readonly project: string;
  readonly sessionId: string | null;
  readonly current: string;
  readonly target: string;
}
export type ChooseDraft = (
  conflict: DraftConflict,
) => Promise<"current" | "target" | "cancel">;

/** 同一 Agent 可显式切换运行方式，目标连接提交成功时同步保存选择。 */
export interface AgentRuntimeSwitch {
  readonly runtimeId: string;
  readonly chooseDraft?: ChooseDraft;
  /** 仅可取消等待当前轮结束，不中断会话或已开始的提交。 */
  readonly waitSignal?: AbortSignal;
  readonly isCurrent?: () => boolean;
  readonly commit: () => void;
}

/** Observable switch boundaries; listeners never control the switch. */
export type AgentSwitchProgressEvent =
  | {
      readonly type: "stage";
      /** 仅在本机说明受影响的项目和会话，不写入复制的诊断信息。 */
      readonly localContext?: string;
      readonly stage:
        | "queued" | "current" | "target" | "openQueue" | "idle" | "history"
        | "commit" | "dispose" | "select" | "rollback";
    }
  | { readonly type: "connection"; readonly event: RuntimePreparationEvent }
  | { readonly type: "stopRequested"; readonly count: number }
  | { readonly type: "failure"; readonly error: string };

export type AgentSwitchProgressListener = (
  event: AgentSwitchProgressEvent,
) => void;

export type ApprovalMode = "ask" | "auto-allow";
export type ChatWidth = "standard" | "wide" | "full";
export type MessageStreamMode = "process" | "conclusion";
export type StatusCardMode = "auto" | "panel" | "mini";

export interface SessionStatusViewState {
  readonly mode: StatusCardMode;
}

export interface ProjectPreferenceValues {
  readonly interactionByAgent: Readonly<Record<string, { readonly mode: "queue" | "steer" }>>;
  readonly approvalMode: ApprovalMode;
  readonly autoAnswerQuestions: boolean;
  readonly chatWidth: ChatWidth;
  readonly messageStreamShowTodos: boolean;
  readonly messageStreamMode: MessageStreamMode;
  readonly sessionAutoArchiveEnabled: boolean;
  readonly sessionAutoArchiveOlderThanDays: number;
}

export interface ProjectPreferences {
  setAgentInteraction(agentId: string, value: "queue" | "steer"): void;
  getState: () => ProjectPreferenceValues;
  subscribe: (
    listener: (
      state: ProjectPreferenceValues,
      previous: ProjectPreferenceValues,
    ) => void,
  ) => () => void;
  setApprovalMode(mode: ApprovalMode): void;
  setAutoAnswerQuestions(enabled: boolean): void;
  setChatWidth(width: ChatWidth): void;
  setMessageStreamShowTodos(enabled: boolean): void;
  setMessageStreamMode(mode: MessageStreamMode): void;
  setSessionAutoArchive(enabled: boolean, olderThanDays?: number): void;
  reset(): void;
}

export interface SessionDraft {
  isCurrent(): boolean;
  fail(reason: string): void;
}

export type StartSessionResult = { ok: true } | { ok: false; reason: string };

declare const annotationTargetBrand: unique symbol;

/** Identity of an editable annotation draft within its Project instance. */
export interface AnnotationDraftTarget {
  readonly [annotationTargetBrand]: true;
}

export type SessionSelection =
  | { readonly kind: "draft" }
  | { readonly kind: "history"; readonly sessionId: string };

export type SessionDeliveryResult = { ok: true } | { ok: false; reason: string };

export interface ProjectRuntimeDebugEntry {
  readonly diagnosticScope?: string;
  readonly agentKey?: string;
  readonly queueSaveError?: string | null;
  readonly cacheSaveError?: string | null;
  readonly sessionId: string | null;
  readonly workspacePath: string;
  readonly isActive: boolean;
  readonly listOnly: boolean;
  readonly isAgentRunning: boolean;
  readonly turnState: string;
  readonly queuedPrompts: number;
  readonly pendingApprovals: number;
  readonly agentCrashed: string | null;
  readonly busy: boolean;
  readonly busyReason: string | null;
}

export interface ProjectCloseParticipant {
  readonly id: string;
  check(path: string): boolean | Promise<boolean>;
  closed(path: string): void | Promise<void>;
}

export type { FormViewItem, FormViewState } from "./interactions/form.ts";
export type { RuntimeStatusValues } from "./conversation/runtimeStatusTypes.ts";
export type {
  AssistantMessageItem,
  PlanItem,
  SessionItem,
  SystemNoticeItem,
  ToolCallItem,
  UserMessageItem,
} from "./conversation/types.ts";
export type { PendingPermission, PendingQuestions } from "./interactions/types.ts";
export type {
  SessionActivity,
  SessionCatalogState,
} from "./sessions/indexTypes.ts";
export type { SessionTarget } from "./sessions/types.ts";
export type {
  WorkspaceSnapshot,
  WorkspaceToolPaths,
  WorkspaceView,
} from "./workspace/types.ts";
