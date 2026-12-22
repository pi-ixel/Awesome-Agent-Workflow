import {
  ACP_CONNECTION_POOL_SIZE,
  ACP_CONNECTION_WARM_SIZE,
  type AcpChannelLease,
  type AcpChannelOptions,
  type AcpConnectionPoolPort,
  type AcpConnectionPort,
  type AcpSharedConnectionPoolPort,
} from "../types.ts";
import { AcpConnectionPool } from "./AcpConnectionPool.ts";
import { isAcpCapacityError, unconfirmedCleanup } from "../protocol/errors.ts";

type Configuration = {
  readonly key: string;
  readonly connect: () => Promise<AcpConnectionPort>;
};
type Slot = {
  readonly config: Configuration;
  readonly pool: AcpConnectionPool;
  readonly processRevision: number;
  users: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  idleRevision: number;
  isRetiring?: boolean;
  cleanup?: () => Promise<unknown>;
  failure?: Error;
};

const IDLE_RETIRE_MS = 60_000;

function warmupFailure(errors: readonly unknown[]): Error | undefined {
  if (!errors.length) return undefined;
  const details = [
    ...new Set(
      errors.map((error) =>
        error instanceof Error ? error.message : String(error),
      ),
    ),
  ].join("; ");
  return new AggregateError(errors, `ACP connection warmup failed: ${details}`);
}

/** 单一物理额度的配置分区；占位早于启动，确认退出后才归还额度。 */
export class SharedConnectionPool implements AcpSharedConnectionPoolPort {
  private readonly slots: Slot[] = [];
  private readonly configs = new Map<string, Configuration>();
  private current: Configuration;
  private candidate?: { revision: number; config: Configuration };
  private revision = 0;
  private changed = 0;
  private readonly expanding = new Set<Configuration>();
  private readonly waiters = new Set<() => void>();
  private serial: Promise<unknown> = Promise.resolve();
  private stopping?: Promise<void>;
  private isStopping = false;
  private failure?: Error;

  constructor(
    connect: () => Promise<AcpConnectionPort>,
    key: string,
    private readonly onClosed: () => void,
    private readonly physicalRoom = () => ACP_CONNECTION_POOL_SIZE,
  ) {
    this.current = this.configuration(key, connect);
  }

  private configuration(
    key: string,
    connect: Configuration["connect"],
  ): Configuration {
    let config = this.configs.get(key);
    if (!config) {
      config = { key, connect };
      this.configs.set(key, config);
    }
    return config;
  }

  capacityChanged(): void {
    this.notify();
  }

  private room(): number {
    return Math.min(
      ACP_CONNECTION_POOL_SIZE - this.slots.length,
      this.physicalRoom(),
    );
  }

  private notify(): void {
    this.changed++;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  private wait(version: number): Promise<void> {
    if (version !== this.changed || this.isStopping) return Promise.resolve();
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const task = this.serial.then(() => {
      if (this.isStopping) throw new Error("ACP pool is stopping");
      return run();
    });
    this.serial = task.catch(() => {});
    return task;
  }

  private async remove(slot: Slot): Promise<void> {
    // 回收失败的进程继续占额度，不能以删除数组元素的方式假装已退出。
    this.cancelIdle(slot);
    slot.isRetiring = true;
    await slot.cleanup?.();
    await slot.pool.shutdown();
    this.slots.splice(this.slots.indexOf(slot), 1);
    this.notify();
  }

  private async create(
    config: Configuration,
    processRevision = 0,
  ): Promise<Slot> {
    const slot: Slot = {
      config,
      processRevision,
      pool: new AcpConnectionPool(config.connect, undefined, undefined, 1),
      users: 0,
      idleRevision: 0,
    };
    this.slots.push(slot);
    try {
      await slot.pool.ensureAvailable();
      return slot;
    } catch (error) {
      const cleanup = unconfirmedCleanup(error);
      if (cleanup) {
        slot.cleanup = cleanup;
        slot.failure =
          error instanceof Error ? error : new Error(String(error));
      } else await this.remove(slot);
      throw error;
    }
  }

  private async available(
    config: Configuration,
    evict: boolean,
    minimumProcessRevision = 0,
  ): Promise<Slot | undefined> {
    const matches = this.slots.filter(
      (slot) =>
        slot.config === config &&
        slot.processRevision >= minimumProcessRevision,
    );
    const ready = this.readySlots(config, minimumProcessRevision).sort(
      (a, b) => a.users - b.users,
    )[0];
    if (ready) return ready;
    // 故障槽的替换也必须先确认旧进程终止，由单槽池负责恢复。
    if (matches[0]) {
      if (matches[0].failure) throw matches[0].failure;
      await matches[0].pool.ensureAvailable();
      return matches[0];
    }
    if (this.room() <= 0 && evict) {
      const idle = this.slots.find(
        (slot) => slot.users === 0 && slot.config !== this.candidate?.config,
      );
      if (idle) await this.remove(idle);
    }
    if (this.room() <= 0) return undefined;
    try {
      return await this.create(config, minimumProcessRevision);
    } catch (error) {
      // 账面有余量却被底座拒绝时，等待只会被本次失败自身的回收唤醒而空转重启进程。
      if (isAcpCapacityError(error) && this.room() <= 0) return undefined;
      throw error;
    }
  }

  private async ensure(config: Configuration): Promise<void> {
    if (this.isStopping) throw new Error("ACP pool is stopping");
    if (this.readySlots(config).length) return;
    for (;;) {
      const version = this.changed;
      if (await this.enqueue(() => this.available(config, true))) return;
      await this.wait(version);
    }
  }

  private async fill(config: Configuration): Promise<void> {
    if (this.isStopping) throw new Error("ACP pool is stopping");
    // 健康分区无需等待其他 Agent 的握手，也不能预留第五个槽。
    const ready = this.readySlots(config).length;
    if (
      ready >= ACP_CONNECTION_WARM_SIZE ||
      (ready > 0 && this.slots.length >= ACP_CONNECTION_POOL_SIZE)
    )
      return;
    const initialized = await this.enqueue(async () => {
      if (this.slots.length !== 0 || this.room() < ACP_CONNECTION_WARM_SIZE)
        return false;
      const results = await Promise.allSettled(
        Array.from({ length: ACP_CONNECTION_WARM_SIZE }, () =>
          this.create(config),
        ),
      );
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      this.failure = warmupFailure(errors);
      if (this.slots.every((slot) => slot.pool.size === 0) && this.failure)
        throw this.failure;
      return true;
    });
    if (initialized) return;
    await this.ensure(config);
    await this.enqueue(async () => {
      const count = Math.max(
        0,
        Math.min(
          this.room(),
          ACP_CONNECTION_WARM_SIZE -
            this.slots.filter((slot) => slot.config === config).length,
        ),
      );
      const results = await Promise.allSettled(
        Array.from({ length: count }, () => this.create(config)),
      );
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      this.failure = warmupFailure(errors);
    });
  }

  private cancelIdle(slot: Slot): void {
    slot.idleRevision++;
    clearTimeout(slot.idleTimer);
    slot.idleTimer = undefined;
  }

  private retireWhenIdle(slot: Slot): void {
    const surplus = () =>
      !this.isStopping &&
      !slot.isRetiring &&
      slot.users === 0 &&
      this.slots.includes(slot) &&
      this.readySlots(slot.config).length > ACP_CONNECTION_WARM_SIZE;
    if (!surplus()) return;
    const revision = slot.idleRevision;
    void slot.pool.whenIdle().then(() => {
      if (revision !== slot.idleRevision || !surplus()) return;
      const requests = slot.pool.idleRequestRevisions();
      slot.idleTimer = setTimeout(() => {
        void this.enqueue(async () => {
          if (revision !== slot.idleRevision || !surplus()) return;
          const currentRequests = slot.pool.idleRequestRevisions();
          if (
            requests.length !== currentRequests.length ||
            requests.some(
              (request, index) =>
                request === undefined || request !== currentRequests[index],
            )
          ) {
            this.retireWhenIdle(slot);
            return;
          }
          await this.remove(slot);
        }).catch(() => {
          // A failed shutdown keeps its physical slot reserved.
        });
      }, IDLE_RETIRE_MS);
    });
  }

  private expandForQueue(slot: Slot, background: boolean): void {
    const { config } = slot;
    if (this.isStopping || this.room() <= 0 || this.expanding.has(config))
      return;
    this.expanding.add(config);
    void this.enqueue(async () => {
      const ready = this.readySlots(config, slot.processRevision);
      if (
        this.room() <= 0 ||
        !ready.includes(slot) ||
        !slot.pool.hasQueuedRequests ||
        ready.some((candidate) => candidate.pool.canAdmit(background))
      )
        return;
      const extra = await this.create(
        config,
        Math.max(...ready.map((item) => item.processRevision)),
      );
      this.retireWhenIdle(extra);
    })
      .catch(() => {
        // The request remains queued on its owning connection.
      })
      .finally(() => this.expanding.delete(config));
  }

  private lease(
    config: Configuration,
    options?: AcpChannelOptions,
  ): AcpChannelLease {
    const slot = this.readySlots(config, options?.minimumProcessRevision).sort(
      (a, b) =>
        b.processRevision - a.processRevision ||
        Number(b.pool.canAdmit(options?.background === true)) -
          Number(a.pool.canAdmit(options?.background === true)) ||
        a.pool.runningRequests - b.pool.runningRequests ||
        a.users - b.users,
    )[0];
    if (this.isStopping) throw new Error("ACP pool is stopping");
    if (!slot) throw new Error("No ready ACP connection");
    const lease = slot.pool.openChannel({
      ...options,
      onQueued: (background) => this.expandForQueue(slot, background),
    });
    this.cancelIdle(slot);
    slot.users++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      slot.users--;
      this.notify();
      this.retireWhenIdle(slot);
      if (
        slot.users === 0 &&
        slot.config !== this.current &&
        slot.config !== this.candidate?.config
      ) {
        void this.enqueue(async () => {
          if (
            slot.users === 0 &&
            slot.config !== this.current &&
            slot.config !== this.candidate?.config &&
            this.slots.includes(slot)
          )
            await this.remove(slot);
        }).catch(() => {
          /* 未确认回收的槽继续占用额度。 */
        });
      }
    };
    return {
      ...lease,
      processRevision: slot.processRevision,
      close: () => {
        lease.close();
        release();
      },
      release: async (closeRemote) => {
        try {
          await lease.release(closeRemote);
        } finally {
          release();
        }
      },
      recover: async () => {
        try {
          await lease.recover();
        } finally {
          release();
        }
      },
    };
  }

  private async acquire(
    config: Configuration,
    options?: AcpChannelOptions,
  ): Promise<AcpChannelLease> {
    const minimum = options?.minimumProcessRevision;
    const newestRevision = (slots: Slot[]) =>
      Math.max(...slots.map((slot) => slot.processRevision));
    const canAdmit = (slots: Slot[]) => {
      const revision = newestRevision(slots);
      return slots.some(
        (slot) =>
          slot.processRevision === revision &&
          slot.pool.canAdmit(options?.background === true),
      );
    };
    const newest = (slots: Slot[]) => {
      const revision = newestRevision(slots);
      return slots.filter((slot) => slot.processRevision === revision);
    };
    // 连接全忙且不能扩容时，等任一连接腾出一个位置再重新分配：直接排队可能落在一轮
    // 长回复之后，打开会话会一直等到那轮回复结束。指定进程版本的调用方仍按原方式排队。
    const saturated = (slots: Slot[]) =>
      minimum === undefined && !canAdmit(slots) && this.room() <= 0;
    const ready = this.readySlots(config, minimum);
    if (ready.length && !saturated(ready) && (this.room() <= 0 || canAdmit(ready)))
      return this.lease(config, options);
    for (;;) {
      const version = this.changed;
      let released: Promise<unknown> | undefined;
      const lease = await this.enqueue(async () => {
        const matches = this.readySlots(config, minimum);
        if (matches.length && saturated(matches)) {
          // 判定全忙的同时就开始等：晚一步的话，位置恰好在中间空出来会没人叫醒。
          released = Promise.race(
            newest(matches).map((slot) => slot.pool.whenReleased()),
          );
          return undefined;
        }
        if (matches.length) {
          if (!canAdmit(matches) && this.room() > 0) {
            try {
              await this.create(config, newestRevision(matches));
            } catch (error) {
              if (!this.readySlots(config, minimum).length) throw error;
              // Saturated healthy connections can still queue the request.
            }
          }
        } else if (!(await this.available(config, true, minimum)))
          return undefined;
        return this.lease(config, options);
      });
      if (lease) return lease;
      if (released) {
        await Promise.race([this.wait(version), released]);
        if (this.isStopping) throw new Error("ACP pool is stopping");
        continue;
      }
      if (minimum)
        throw new Error(
          "新配置需要新的 ACP 进程，当前连接均在使用中，请稍后重试",
        );
      await this.wait(version);
    }
  }

  scope(key: string, connect: Configuration["connect"]): AcpConnectionPoolPort {
    const config = this.configuration(key, connect);
    const size = () =>
      this.readySlots(config).reduce((sum, slot) => sum + slot.pool.size, 0);
    const recoveryError = () => this.recoveryError;
    return {
      get size() {
        return size();
      },
      get recoveryError() {
        return recoveryError();
      },
      ensureAvailable: () => this.ensure(config),
      warm: () => this.fill(config),
      openChannel: (options) => this.lease(config, options),
      acquireChannel: (options) => this.acquire(config, options),
      prepareSwitch: (factory) => this.prepareSwitch(factory),
      abortSwitch: (revision) => this.abortSwitch(revision),
      commitSwitch: (revision, publish) => this.commitSwitch(revision, publish),
      // 分区不拥有物理进程，只有根所有者可以退出整支连接队伍。
      shutdown: () => Promise.resolve(),
    };
  }

  /** 临时独立配置的所有者释放后回收进程，仍共用同一物理额度。 */
  retireConfiguration(key: string): Promise<void> {
    return this.enqueue(async () => {
      const slots = this.slots.filter((slot) => slot.config.key === key);
      for (const slot of slots) {
        if (slot.users > 0) throw new Error("独立会话尚未释放");
        await this.remove(slot);
      }
      if (this.current.key !== key) this.configs.delete(key);
    });
  }

  private readySlots(
    config: Configuration,
    minimumProcessRevision = 0,
  ): Slot[] {
    return this.slots.filter(
      (slot) =>
        slot.config === config &&
        slot.processRevision >= minimumProcessRevision &&
        !slot.isRetiring &&
        slot.pool.size > 0,
    );
  }

  selectConfiguration(key: string): void {
    const config = this.configs.get(key);
    if (!config || this.isStopping)
      throw new Error("ACP configuration is unavailable");
    this.current = config;
  }

  get size(): number {
    return this.slots.reduce((sum, slot) => sum + slot.pool.size, 0);
  }
  get recoveryError(): unknown {
    return (
      this.failure ??
      this.slots.find((slot) => slot.pool.recoveryError)?.pool.recoveryError
    );
  }
  ensureAvailable(): Promise<void> {
    return this.ensure(this.current);
  }
  warm(): Promise<void> {
    return this.fill(this.current);
  }
  openChannel(options?: AcpChannelOptions): AcpChannelLease {
    return this.lease(this.current, options);
  }
  acquireChannel(options?: AcpChannelOptions): Promise<AcpChannelLease> {
    return this.acquire(this.current, options);
  }

  prepareSwitch(connect: Configuration["connect"]): Promise<number> {
    return this.prepareConfiguration(`switch:${this.revision + 1}`, connect);
  }

  async prepareConfiguration(
    key: string,
    connect: Configuration["connect"],
  ): Promise<number> {
    const revision = ++this.revision;
    const config = this.configuration(key, connect);
    const previous = this.current;
    const previousReady = this.readySlots(previous).length;
    this.candidate = { revision, config };
    try {
      await this.enqueue(async () => {
        // 全部租约被占用时延后建连，提交阶段释放普通会话后再准备目标。
        // 不能为了预热第五条连接，也不能中断正在运行的定时任务。
        await this.available(config, true);
      });
    } catch (error) {
      if (this.candidate?.revision === revision) this.candidate = undefined;
      // 只补回为候选让位的旧连接。冷启动时 current 本身可能就是刚失败的目标。
      if (
        previous !== config &&
        this.current === previous &&
        this.readySlots(previous).length < previousReady
      )
        await this.fill(previous).catch(() => {});
      throw error;
    }
    // 准备期间已被后一次切换取代：之后按版本号中止不到它，在这里收回它的连接。
    if (this.candidate?.revision !== revision) await this.retire(config);
    return revision;
  }

  async abortSwitch(revision: number): Promise<void> {
    if (this.candidate?.revision !== revision) return;
    const { config } = this.candidate;
    this.candidate = undefined;
    await this.retire(config);
  }

  /** 收回一个配置的空闲连接；它正在使用或又成了切换目标时不动。 */
  private retire(config: Configuration): Promise<void> {
    return this.enqueue(async () => {
      for (const slot of [...this.slots])
        if (
          slot.config === config &&
          slot.config !== this.current &&
          slot.config !== this.candidate?.config &&
          slot.users === 0
        )
          await this.remove(slot);
    });
  }

  async commitSwitch(revision: number, publish?: () => void): Promise<void> {
    const candidate = this.candidate;
    if (candidate?.revision !== revision)
      throw new Error("ACP switch is not ready or is superseded");
    if (publish) {
      // 保留原会话时不能等待它自己交还最后一个连接。
      if (!(await this.enqueue(() => this.available(candidate.config, true))))
        throw new Error("当前连接已满，请释放空闲会话后再切换");
    } else await this.ensure(candidate.config);
    await this.enqueue(async () => {
      if (this.candidate !== candidate)
        throw new Error("ACP switch superseded");
      publish?.();
      this.current = candidate.config;
      this.candidate = undefined;
      for (const slot of [...this.slots])
        if (slot.config !== this.current && slot.users === 0)
          await this.remove(slot);
    });
    // 显式切换运行方式时，已核验的候选连接直接接管。下一次常规 warm 再补齐预热数。
    if (!publish) await this.fill(candidate.config);
  }

  shutdown(options?: { force?: boolean }): Promise<void> {
    if (this.stopping) return this.stopping;
    this.isStopping = true;
    for (const slot of this.slots) this.cancelIdle(slot);
    this.notify();
    this.stopping = this.serial.then(async () => {
      const results = await Promise.allSettled(
        this.slots.map(async (slot) => {
          await slot.cleanup?.();
          await slot.pool.shutdown(options);
        }),
      );
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      if (errors.length)
        throw new AggregateError(errors, "ACP shared pool shutdown failed");
      this.slots.length = 0;
      this.onClosed();
    });
    const task = this.stopping;
    void task.catch(() => {
      if (this.stopping === task) this.stopping = undefined;
    });
    return this.stopping;
  }
}
