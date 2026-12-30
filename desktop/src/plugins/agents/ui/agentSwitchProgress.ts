import { createStore } from "zustand/vanilla";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import type { AgentsService, AgentSwitchGuard } from "../service.ts";
import type {
  AgentRuntimeSwitch,
  AgentSwitchProgressEvent,
  DraftConflict,
  ChooseDraft,
} from "../../project/types.ts";
import type { ProjectSessions } from "../../project/service.ts";

type Stage =
  Extract<AgentSwitchProgressEvent, { type: "stage" }>["stage"] | "guard";
export const stageNames: Record<Stage, string> = {
  guard: "检查并停止进行中的工作",
  queued: "等待切换队列",
  current: "准备当前 Agent 连接",
  target: "启动目标 Agent 并建立连接",
  openQueue: "等待已有会话操作结束",
  idle: "等待当前回复和审批结束",
  history: "核对并恢复当前会话",
  commit: "切换到目标 Agent",
  dispose: "清理旧会话",
  select: "更新当前 Agent",
  rollback: "清理未完成的切换",
};

/** 提交起切换原子完成，之前的准备和等待都可取消。 */
const committedStages: ReadonlySet<Stage> = new Set([
  "commit",
  "dispose",
  "select",
  "rollback",
]);
export function canCancelSwitch(progress: SwitchProgress): boolean {
  const stage = progress.steps.at(-1)?.stage;
  return (
    progress.status === "running" &&
    stage !== undefined &&
    !committedStages.has(stage)
  );
}

export interface SwitchStep {
  readonly stage: Stage;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly failed?: boolean;
}

export interface SwitchProgress {
  readonly id: number;
  readonly targetId: string;
  readonly targetName: string;
  readonly runtimeId?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly status: "running" | "success" | "failed";
  readonly replacedPrevious: boolean;
  readonly steps: readonly SwitchStep[];
  readonly shared?: boolean;
  readonly startedConnections: number;
  readonly handshakes: number;
  readonly readyConnections: number;
  readonly failedConnections: number;
  readonly connectionError?: string;
  readonly error?: string;
  readonly cleanupError?: string;
  readonly failedStage?: Stage;
  readonly localContext?: string;
  readonly selectedAgent?: string;
  readonly stopRequested?: number;
  readonly drafts?: DraftConflict;
}

export function createAgentSwitchProgress(
  sessions: Pick<ProjectSessions, "switchAgent">,
  agents: Pick<AgentsService, "resolve" | "selectedId">,
  getGuard?: () => AgentSwitchGuard | undefined,
) {
  const store = createStore<{ current: SwitchProgress | null }>(() => ({
    current: null,
  }));
  let revision = 0;
  let retrySuccess: (() => void) | undefined;
  let retryRuntime: AgentRuntimeSwitch | undefined;
  let switchController: AbortController | undefined;
  let waiting:
    | { id: number; resolve: (value: Awaited<ReturnType<ChooseDraft>>) => void }
    | undefined;
  function choose(id: number, side: Awaited<ReturnType<ChooseDraft>>) {
    if (!waiting || waiting.id !== id) return;
    waiting.resolve(side);
    waiting = undefined;
    update(id, (p) => ({ ...p, drafts: undefined }));
  }
  const label = (id: string) => agents.resolve(id)?.displayName ?? id;

  function update(
    id: number,
    change: (current: SwitchProgress) => SwitchProgress,
  ) {
    store.setState(({ current }) =>
      current?.id === id ? { current: change(current) } : {},
    );
  }

  function event(id: number, value: AgentSwitchProgressEvent) {
    update(id, (current) => {
      if (current.status !== "running") return current;
      if (value.type === "stage") {
        const now = Date.now();
        const previous = current.steps.at(-1);
        if (previous?.stage === value.stage) return current;
        return {
          ...current,
          localContext: value.localContext ?? current.localContext,
          steps: [
            ...current.steps.slice(0, -1),
            ...(previous ? [{ ...previous, endedAt: now }] : []),
            { stage: value.stage, startedAt: now },
          ],
        };
      }
      if (value.type === "stopRequested")
        return { ...current, stopRequested: value.count };
      if (value.type === "failure")
        return {
          ...current,
          error: redactText(value.error),
          failedStage: current.steps.at(-1)?.stage,
          steps: current.steps.map((step, index) =>
            index === current.steps.length - 1
              ? { ...step, failed: true }
              : step,
          ),
        };
      switch (value.event.kind) {
        case "starting":
          return {
            ...current,
            shared: value.event.shared,
            startedConnections: current.startedConnections + 1,
          };
        case "handshake":
          return { ...current, handshakes: current.handshakes + 1 };
        case "ready":
          return { ...current, readyConnections: current.readyConnections + 1 };
        case "failed":
          return {
            ...current,
            failedConnections: current.failedConnections + 1,
            connectionError: redactText(value.event.error),
          };
      }
    });
  }

  async function start(
    targetId: string,
    onRetrySuccess?: () => void,
    runtime?: AgentRuntimeSwitch,
    isRetry = false,
  ): Promise<void> {
    if (waiting) choose(waiting.id, "cancel");
    const id = ++revision;
    const pending = new AbortController();
    switchController = pending;
    const previous = store.getState().current;
    const guard = getGuard?.();
    if (!isRetry) {
      retrySuccess = onRetrySuccess;
      retryRuntime = runtime;
    }
    const now = Date.now();
    store.setState({
      current: {
        id,
        targetId,
        runtimeId: runtime?.runtimeId,
        targetName: runtime
          ? `${label(targetId)} · ${runtime.runtimeId.toUpperCase()}`
          : label(targetId),
        startedAt: now,
        status: "running",
        replacedPrevious: previous?.status === "running",
        steps: [{ stage: guard ? "guard" : "queued", startedAt: now }],
        startedConnections: 0,
        handshakes: 0,
        readyConnections: 0,
        failedConnections: 0,
      },
    });
    try {
      if (runtime?.isCurrent?.() === false)
        throw new Error("程序路径已变更，请重新确认切换");
      if (guard) {
        const work = runtime
          ? await guard.activeWork()
          : await guard.activeWork().catch(() => []);
        if (id !== revision) throw new Error("切换已被后续确认替代");
        if (runtime && work.length > 0)
          throw new Error(
            "请等待任务结束或主动停止后切换运行方式。" + guard.describe(work),
          );
        if (work.length > 0) await guard.stopAll(work);
        if (id !== revision) throw new Error("切换已被后续确认替代");
        pending.signal.throwIfAborted();
      }
      const report = (next: AgentSwitchProgressEvent) => event(id, next);
      if (runtime) {
        await sessions.switchAgent(targetId, report, {
          ...runtime,
          waitSignal: pending.signal,
          chooseDraft: (drafts) => {
            if (revision !== id) return Promise.resolve("cancel");
            return new Promise((resolve) => {
              waiting = { id, resolve };
              update(id, (p) => ({ ...p, drafts }));
            });
          },
        }, pending.signal);
      } else await sessions.switchAgent(targetId, report, undefined, pending.signal);
      if (id !== revision) throw new Error("切换已被后续确认替代");
      if (isRetry) retrySuccess?.();
      const endedAt = Date.now();
      update(id, (current) => ({
        ...current,
        status: "success",
        endedAt,
        steps: current.steps.map((step, index) =>
          index === current.steps.length - 1 ? { ...step, endedAt } : step,
        ),
      }));
    } catch (error) {
      if (pending.signal.aborted && id === revision) {
        store.setState({ current: null });
        return;
      }
      const endedAt = Date.now();
      const message = redactText(
        error instanceof Error ? error.message : String(error),
      );
      update(id, (current) => ({
        ...current,
        status: "failed",
        endedAt,
        error: current.error ?? message,
        cleanupError:
          current.error && current.error !== message ? message : undefined,
        failedStage: current.failedStage ?? current.steps.at(-1)?.stage,
        selectedAgent: label(agents.selectedId),
        steps: current.steps.map((step, index) =>
          index === current.steps.length - 1
            ? {
                ...step,
                endedAt,
                failed:
                  current.failedStage === undefined ||
                  step.stage === current.failedStage,
              }
            : step,
        ),
      }));
      throw error;
    }
  }

  return {
    store,
    start,
    choose,
    cancel(id: number) {
      const current = store.getState().current;
      if (current?.id === id && canCancelSwitch(current))
        switchController?.abort();
    },
    retry() {
      const current = store.getState().current;
      if (current?.status === "failed")
        return start(current.targetId, retrySuccess, retryRuntime, true);
      return Promise.resolve();
    },
    dismiss(id: number) {
      const current = store.getState().current;
      if (current?.id === id && current.status !== "running")
        store.setState({ current: null });
    },
  };
}

export type AgentSwitchProgressController = ReturnType<
  typeof createAgentSwitchProgress
>;
