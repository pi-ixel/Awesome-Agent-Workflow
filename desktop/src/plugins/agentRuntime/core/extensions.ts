import type { SessionPort } from "../types.ts";

/** 扩展均由已绑定的会话提供。调用方不能覆盖会话标识、工作目录或工作区。 */
export interface SessionContext {
  readonly used: number | null;
  readonly capacity: number | null;
  readonly percentage: number | null;
  readonly canSummarize: boolean | null;
  readonly summary: string | null;
  readonly attachments: readonly {
    readonly type: string;
    readonly path?: string;
    readonly uri?: string;
  }[];
}

export interface SessionFileDiff {
  readonly file: string;
  readonly status: "added" | "modified" | "deleted" | "renamed" | "untracked";
  readonly patch?: string;
  readonly additions?: number;
  readonly deletions?: number;
}

export interface SessionChild {
  readonly sessionId: string;
  readonly title: string | null;
  readonly updatedAt?: string;
}

export interface SessionExtensions {
  readonly capabilities: Readonly<
    Record<
      "context" | "diff" | "children" | "command" | "summarize" | "revert",
      boolean
    >
  >;
  context(): Promise<SessionContext>;
  diff(messageId?: string): Promise<readonly SessionFileDiff[]>;
  children(): Promise<readonly SessionChild[]>;
  command(input: {
    readonly name: string;
    readonly arguments?: string;
  }): ReturnType<SessionPort["prompt"]>;
  summarize(input: {
    readonly providerId: string;
    readonly modelId: string;
  }): Promise<void>;
  revert(input: {
    readonly messageId: string;
    readonly partId?: string;
    readonly confirmedFileChanges: true;
  }): Promise<void>;
}
