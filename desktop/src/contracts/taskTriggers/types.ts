/** 事件任务的来源与宿主接口（src-tauri/src/task_triggers）。 */
export type EventTrigger =
  | {
      readonly kind: "http";
      readonly url: string;
      readonly key: string;
      readonly minutes: number;
      /** 请求头单独加密保存，这里只记有没有。 */
      readonly hasHeader?: boolean;
    }
  | {
      readonly kind: "command";
      readonly command: string;
      readonly key: string;
      readonly minutes: number;
    }
  | { readonly kind: "call"; readonly name: string }
  | {
      readonly kind: "folder";
      readonly folder: string;
      readonly pattern: string;
    }
  | {
      readonly kind: "script";
      readonly script: string;
      /** 0 表示一直运行。 */
      readonly minutes: number;
    };

export interface TriggerWatch {
  readonly taskId: string;
  readonly cwd: string;
  readonly armedAt: number;
  readonly source: EventTrigger;
}

export interface TriggerStatus {
  readonly taskId: string;
  readonly isChecking: boolean;
  readonly lastAt: number | null;
  readonly nextAt: number | null;
  readonly problem: string | null;
}

export interface TriggerRow {
  readonly id: string;
  readonly title: string;
  readonly isEvent: boolean;
}

export interface TriggerLogLine {
  readonly at: number;
  readonly text: string;
  readonly tone: "info" | "event" | "error";
}

export interface TaskEvent {
  readonly seq: number;
  readonly title: string;
  readonly data: unknown;
}

export interface PendingTaskEvent extends TaskEvent {
  readonly taskId: string;
  readonly at: number;
  /** 这个任务一共有几条在等，含这一条。 */
  readonly waiting: number;
}

export interface TaskTriggersHost {
  /** 让监听与启用中的任务一致；没变的不会重启。 */
  sync(watches: readonly TriggerWatch[]): Promise<readonly TriggerStatus[]>;
  check(taskId: string): Promise<boolean>;
  /** 真实读一次，不记录也不触发。 */
  tryOnce(request: {
    readonly taskId?: string;
    readonly source: EventTrigger;
    readonly cwd: string;
    readonly header?: string;
  }): Promise<readonly TriggerRow[]>;
  view(taskId: string): Promise<{
    readonly rows: readonly TriggerRow[];
    readonly log: readonly TriggerLogLine[];
  }>;
  /** 每个任务最早的一条。 */
  pending(): Promise<readonly PendingTaskEvent[]>;
  finish(seqs: readonly number[]): Promise<void>;
  discard(taskId: string): Promise<void>;
  setHeader(taskId: string, header: string | null): Promise<void>;
  forget(taskId: string): Promise<void>;
  /** 读脚本草稿；给出 script 时先写入。 */
  draft(
    taskId: string,
    script?: string,
  ): Promise<{ readonly folder: string; readonly script: string }>;
  /** 给外部程序用的命令：在 PATH 里是 `aaw`，否则是带引号的完整路径。 */
  program(): Promise<string>;
  listenStatus(receive: (status: TriggerStatus) => void): Promise<() => void>;
  listenEvents(receive: () => void): Promise<() => void>;
}
