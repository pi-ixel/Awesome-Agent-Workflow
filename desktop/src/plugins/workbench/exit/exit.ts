import type { HostExitGate, WindowHost } from "../../host/types.ts";
import type {
  ExitParticipant,
  ExitReason,
  ExitRequest,
  WorkbenchExit,
} from "../types.ts";

const EXIT_MIN_DISPLAY_MS = 2_000;
const EXIT_CLEANUP_BUDGET_MS = 10_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ExitCoordinator implements WorkbenchExit {
  private readonly participants = new Map<string, ExitParticipant>();
  private readonly windowListeners = new Set<() => void>();
  private inFlight = false;
  private disposed = false;
  private releasePendingUpdate?: () => void;

  constructor(
    private readonly window: WindowHost,
    private readonly gate: HostExitGate,
  ) {}

  registerExit(participant: ExitParticipant): () => void {
    if (this.disposed) throw new Error("Workbench is disposed");
    if (this.participants.has(participant.id))
      throw new Error(`Duplicate exit participant: ${participant.id}`);
    this.participants.set(participant.id, participant);
    return () => {
      if (this.participants.get(participant.id) === participant)
        this.participants.delete(participant.id);
    };
  }

  subscribeExitWork(listener: () => void): () => void {
    const release = [...this.participants.values()].map((item) =>
      item.subscribeWork?.(listener),
    );
    return () => release.forEach((stop) => stop?.());
  }

  getExitWork(reason: ExitReason): readonly string[] {
    const work: string[] = [];
    for (const participant of this.participants.values()) {
      const description = participant.describeWork?.(reason);
      if (description) work.push(description);
    }
    return work;
  }

  hasExitWork(reason: ExitReason): boolean {
    for (const item of this.participants.values()) {
      if (item.describeWork?.(reason)) return true;
    }
    return false;
  }

  listenForClose(onClose: () => void): () => void {
    if (this.disposed) return () => {};
    let detach: (() => void) | undefined;
    const release = () => {
      if (this.windowListeners.delete(release)) detach?.();
    };
    this.windowListeners.add(release);
    void this.window
      .listenForClose(() => {
        if (
          this.windowListeners.has(release) &&
          !this.inFlight &&
          !this.gate.isExiting()
        )
          onClose();
      })
      .then((unlisten) => {
        if (this.windowListeners.has(release)) detach = unlisten;
        else unlisten();
      })
      .catch((error: unknown) =>
        console.error("Window close listener failed", error),
      );
    return release;
  }

  async requestExit(request: ExitRequest): Promise<boolean> {
    if (this.disposed || this.inFlight || this.gate.isExiting()) return false;
    this.inFlight = true;
    let releaseGate: (() => void) | undefined;
    const checkpoint = () =>
      Promise.all(
        [...this.participants.values()].map(async (item) =>
          item.checkpoint?.(),
        ),
      );
    try {
      if (request.reason === "idle-update") {
        if (this.hasExitWork(request.reason)) return false;
        releaseGate = this.gate.begin();
        if (!releaseGate) return false;
        this.releasePendingUpdate = releaseGate;
        // 同一调用栈内锁住新任务并通知原生更新器。
        const startedAt = Date.now();
        await request.prepareUpdate();
        await checkpoint();
        await Promise.all(
          [...this.participants.values()].map(async (item) =>
            item.flushForUpdate?.(),
          ),
        );
        if (this.disposed) throw new Error("更新服务已关闭");
        const rollback: (() => void)[] = [];
        try {
          for (const item of this.participants.values()) {
            const undo = item.beforeUpdateHandoff?.(request.version, startedAt);
            if (undo) rollback.push(undo);
          }
          this.releasePendingUpdate = undefined;
          await request.handoff();
        } catch (error) {
          for (const undo of rollback.reverse()) undo();
          throw error;
        }
        return true;
      }
      for (const item of this.participants.values()) {
        if (item.check && !(await item.check())) return false;
      }
      if (this.disposed) return false;
      if (
        request.reason === "update" &&
        !request.force &&
        this.hasExitWork("update")
      )
        return false;
      releaseGate = this.gate.begin();
      if (!releaseGate) return false;
      const prepare = async () => {
        await checkpoint().catch((error: unknown) => {
          if (request.reason === "update") throw error;
          console.error("Workspace checkpoint failed", error);
        });
        const outcomes = await Promise.allSettled(
          [...this.participants.values()].map(async (item) =>
            item.prepare?.(request.reason, request.force),
          ),
        );
        const failures = outcomes.flatMap((outcome) =>
          outcome.status === "rejected" ? [outcome.reason as unknown] : [],
        );
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1)
          throw new AggregateError(failures, "Exit preparation failed");
      };
      if (request.reason === "update") {
        this.releasePendingUpdate = releaseGate;
        await prepare();
        if (this.disposed) return false;
        this.releasePendingUpdate = undefined;
        await request.handoff();
      } else {
        request.onAccepted();
        const hidden = delay(EXIT_MIN_DISPLAY_MS)
          .then(() => this.window.hide())
          .catch((error: unknown) =>
            console.error("Window hide failed", error),
          );
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const budget = new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, EXIT_CLEANUP_BUDGET_MS);
        });
        const prepared = prepare().catch((error: unknown) =>
          console.error("Exit preparation failed", error),
        );
        // Keep the workbench rendered until the native window has hidden.
        const cleanup = Promise.all([hidden, prepared])
          .then(() => request.shutdown(request.force))
          .catch((error: unknown) =>
            console.error("Desktop shutdown failed", error),
          );
        await Promise.race([cleanup, budget]);
        clearTimeout(timeout);
        await this.window.forceClose();
      }
      return true;
    } catch (error) {
      releaseGate?.();
      throw error;
    } finally {
      this.inFlight = false;
      this.releasePendingUpdate = undefined;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.releasePendingUpdate?.();
    this.releasePendingUpdate = undefined;
    for (const release of this.windowListeners) release();
    this.participants.clear();
  }
}
