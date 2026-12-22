interface RequestOptions {
  readonly foregroundPrompt?: boolean;
  readonly background?: boolean;
  readonly signal?: AbortSignal;
  readonly onQueued?: (background: boolean) => void;
}

function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error
    ? reason
    : new Error("Request aborted", { cause: reason });
}

interface WaitingRequest {
  background: boolean;
  readonly signal?: AbortSignal;
  readonly run: () => Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  cleanup: () => void;
}

/** Per-connection admission for list/new/load/prompt. Control traffic bypasses it. */
export class RequestScheduler {
  private readonly idleWaiters = new Set<() => void>();
  private readonly releaseWaiters = new Set<() => void>();
  private readonly waiting: WaitingRequest[] = [];
  private running = 0;
  private revision = 0;
  private backgroundRunning = 0;
  private closed: Error | undefined;

  get hasQueuedRequests(): boolean {
    return this.waiting.length > 0;
  }

  get runningRequests(): number {
    return this.running;
  }

  get idleRequestRevision(): number | undefined {
    return this.running === 0 && this.waiting.length === 0
      ? this.revision
      : undefined;
  }

  canAdmit(background: boolean): boolean {
    return (
      !this.closed &&
      this.waiting.length === 0 &&
      this.running < this.capacity &&
      (!background || this.backgroundRunning === 0)
    );
  }

  whenIdle(): Promise<void> {
    if (this.running === 0 && this.waiting.length === 0)
      return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.add(resolve));
  }

  /** 下一次有请求结束、排队请求撤走或调度器关闭时兑现：调用方据此重新判断能否接新请求。 */
  whenReleased(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => this.releaseWaiters.add(resolve));
  }

  /** Reserve an idle connection synchronously; never queue diagnostic work. */
  requestIfIdle<T>(operation: () => Promise<T>): Promise<T> | null {
    if (this.closed || this.running !== 0 || this.waiting.length !== 0)
      return null;
    return this.request(operation, { background: true });
  }

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new Error("Request capacity must be a positive integer");
  }

  request<T>(
    operation: () => Promise<T>,
    options: RequestOptions = {},
  ): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    if (options.signal?.aborted)
      return Promise.reject(abortError(options.signal));
    this.revision++;
    return new Promise<T>((resolve, reject) => {
      const entry: WaitingRequest = {
        background: options.background === true,
        signal: options.signal,
        run: operation,
        resolve: (value) => resolve(value as T),
        reject,
        cleanup: () => {},
      };
      const abort = () => {
        const index = this.waiting.indexOf(entry);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        entry.cleanup();
        reject(abortError(options.signal));
        this.drain();
        this.notifyIdle();
        this.notifyReleased();
      };
      entry.cleanup = () => options.signal?.removeEventListener("abort", abort);
      options.signal?.addEventListener("abort", abort, { once: true });
      // 前台消息无需排队时，在本次事件内写出。避免界面同步刷新占住下一次微任务。
      const immediate =
        options.foregroundPrompt && !entry.background && this.canAdmit(false);
      this.waiting.push(entry);
      this.drain(immediate ? entry : undefined);
      if (this.waiting.includes(entry)) options.onQueued?.(entry.background);
    });
  }

  /** Taking over a prewarmed session promotes its queued work, never duplicates it. */
  promote(signal: AbortSignal): void {
    for (const entry of this.waiting) {
      if (entry.signal === signal) entry.background = false;
    }
    this.drain();
  }

  /** Reject queued work. Running work retains its slot until its operation settles. */
  close(reason = new Error("Connection request scheduler closed")): void {
    if (this.closed) return;
    this.closed = reason;
    for (const entry of this.waiting.splice(0)) {
      entry.cleanup();
      entry.reject(reason);
    }
    this.notifyIdle();
    this.notifyReleased();
  }

  private drain(immediate?: WaitingRequest): void {
    while (!this.closed && this.running < this.capacity) {
      let index = this.waiting.findIndex((entry) => !entry.background);
      if (index < 0 && this.backgroundRunning === 0)
        index = this.waiting.findIndex((entry) => entry.background);
      if (index < 0) {
        return;
      }
      const entry = this.waiting.splice(index, 1)[0]!;
      entry.cleanup();
      this.running++;
      if (entry.background) this.backgroundRunning++;
      const run = async () => {
        if (entry !== immediate) await Promise.resolve();
        if (this.closed) throw this.closed;
        return entry.run();
      };
      void run().then(
        (value) => this.finish(entry, true, value),
        (error: unknown) => this.finish(entry, false, error),
      );
    }
  }

  private notifyIdle(): void {
    if (this.running !== 0 || this.waiting.length !== 0) return;
    for (const resolve of this.idleWaiters) resolve();
    this.idleWaiters.clear();
  }

  private notifyReleased(): void {
    for (const resolve of this.releaseWaiters) resolve();
    this.releaseWaiters.clear();
  }

  private finish(
    entry: WaitingRequest,
    succeeded: boolean,
    value: unknown,
  ): void {
    this.running--;
    if (entry.background) this.backgroundRunning--;
    this.drain();
    this.notifyIdle();
    this.notifyReleased();
    if (succeeded) entry.resolve(value);
    else entry.reject(value);
  }
}
