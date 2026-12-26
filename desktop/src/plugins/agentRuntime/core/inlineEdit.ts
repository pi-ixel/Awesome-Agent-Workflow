import type { RuntimeProvider } from "../service.ts";
import { inspectInline, type InlineTarget } from "./inlineQualification.ts";

export interface InlineDocument {
  readonly key: string;
  readonly path: string;
  readonly version: number;
  /** 文档所有者核验路径、版本、项目授权及远端源码外发许可。 */
  current(): boolean;
}
export interface InlineSelection {
  readonly start: number;
  readonly text: string;
  readonly before: string;
  readonly after: string;
}
export interface InlineRequest extends InlineSelection {
  readonly id: number;
  readonly path: string;
  readonly version: number;
  readonly instruction: string;
  readonly kind: "generate" | "refine";
}

export interface InlineChannel {
  /** 未返回替换文本与显式返回空字符串是不同结果。 */
  request(
    input: InlineRequest,
    signal: AbortSignal,
  ): Promise<string | undefined>;
  dispose(): Promise<void>;
}
export interface InlineEditSession {
  generate(source: InlineSelection, instruction: string): Promise<string>;
  refine(instruction: string): Promise<string>;
  cancel(): void;
  dispose(): Promise<void>;
}

export class InlineEditError extends Error {
  constructor(
    readonly reason:
      | "unqualified"
      | "busy"
      | "invalid"
      | "stale"
      | "timeout"
      | "cancelled"
      | "empty-response"
      | "failed",
  ) {
    super(
      reason === "unqualified"
        ? "未验证此通道的只读和取消隔离能力，请切换 Agent"
        : "行内修改未完成",
    );
  }
}

const timeout = 30_000;
const limit = 32_768;

export function createInlineEdit(
  resolve: (agentId: string) => RuntimeProvider | undefined,
) {
  const active = new Map<
    string,
    { owner: RuntimeProvider; close(): Promise<void> }
  >();
  let nextId = 0;
  function capabilities(input: InlineTarget | Pick<InlineTarget, "adapter">) {
    return inspectInline(resolve, input).capabilities;
  }

  async function prepare(
    input: InlineTarget,
    document: InlineDocument,
    signal: AbortSignal,
  ): Promise<InlineEditSession> {
    if (signal.aborted) throw new InlineEditError("cancelled");
    const { adapter, runtimeId, binding, model, effort } = input;
    const target = { adapter, runtimeId, binding, model, effort };
    const { qualified } = inspectInline(resolve, target);
    if (!qualified) throw new InlineEditError("unqualified");
    const { owner, channel: provider, revision, target: bindingRef } = qualified;
    const { key, path, version } = document;
    function current() {
      try {
        return (
          document.key === key &&
          document.path === path &&
          document.version === version &&
          document.current() === true
        );
      } catch {
        return false;
      }
    }
    if (
      !key ||
      !path ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      !current()
    )
      throw new InlineEditError("stale");
    if (active.has(key) || active.size >= 2) throw new InlineEditError("busy");

    const controller = new AbortController();
    const { signal: lifetime } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let snapshot: InlineSelection | undefined;
    let pending = false;
    let disposed: Promise<void> | undefined;
    const failure = () =>
      lifetime.reason instanceof InlineEditError
        ? lifetime.reason
        : new InlineEditError("cancelled");
    function close(reason: InlineEditError["reason"] = "cancelled") {
      if (disposed) return disposed;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      snapshot = undefined;
      disposed = opening
        .then(
          (channel) => channel.dispose(),
          () => {},
        )
        .catch(() => {
          throw new InlineEditError("failed");
        })
        .finally(() => active.delete(key));
      controller.abort(new InlineEditError(reason));
      return disposed;
    }
    function cancel() {
      void close().catch(() => {});
    }
    const deadline = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void close("timeout").catch(() => {}), timeout);
    };
    function check() {
      lifetime.throwIfAborted();
      const { qualified: proof } = inspectInline(resolve, target);
      if (
        !proof ||
        proof.owner !== owner ||
        proof.channel !== provider ||
        proof.revision !== revision ||
        proof.target.agentId !== bindingRef.agentId ||
        !current()
      ) {
        void close("stale").catch(() => {});
        throw new InlineEditError("stale");
      }
      lifetime.throwIfAborted();
    }
    // 界面无需等待提供方处理取消。迟到的通道由 close 收回且不再发请求。
    async function wait<T>(work: Promise<T>): Promise<T> {
      let abort!: () => void;
      const stopped = new Promise<never>((_, reject) => {
        abort = () => reject(failure());
        if (lifetime.aborted) abort();
        else lifetime.addEventListener("abort", abort, { once: true });
      });
      try {
        const result = await Promise.race([work, stopped]);
        check();
        return result;
      } catch {
        void close("failed").catch(() => {});
        throw failure();
      } finally {
        lifetime.removeEventListener("abort", abort);
      }
    }

    const opening = Promise.resolve().then(() => {
      check();
      return provider.prepare(bindingRef, revision, lifetime);
    });
    active.set(key, { owner, close });
    signal.addEventListener("abort", cancel, { once: true });
    deadline();
    if (signal.aborted) cancel();
    const channel = await wait(opening);
    deadline();

    async function request(instruction: string, source?: InlineSelection) {
      check();
      if (pending) throw new InlineEditError("busy");
      if (
        !instruction.trim() ||
        (source !== undefined) === (snapshot !== undefined)
      )
        throw new InlineEditError("invalid");
      if (source) {
        const { start, text, before, after } = source;
        if (
          !Number.isSafeInteger(start) ||
          start < before.length ||
          !text.trim() ||
          text.length > limit ||
          before.length + after.length > 131_072
        )
          throw new InlineEditError("invalid");
        snapshot = Object.freeze({ start, text, before, after });
      }
      if (!snapshot) throw new InlineEditError("invalid");
      const payload: InlineRequest = Object.freeze({
        ...snapshot,
        id: ++nextId,
        path,
        version,
        instruction,
        kind: source ? "generate" : "refine",
      });
      pending = true;
      deadline();
      try {
        const text = await wait(
          Promise.resolve().then(() => {
            check();
            return channel.request(payload, lifetime);
          }),
        );
        if (typeof text !== "string" || text.length > limit) {
          const reason = text === undefined ? "empty-response" : "invalid";
          void close(reason).catch(() => {});
          throw new InlineEditError(reason);
        }
        return text;
      } finally {
        if (!lifetime.aborted) deadline();
        pending = false;
      }
    }
    return {
      generate: (source, instruction) => request(instruction, source),
      refine: (instruction) => request(instruction),
      cancel,
      dispose: () => close(),
    };
  }

  return {
    capabilities,
    prepare,
    async retire(provider?: RuntimeProvider) {
      await Promise.all(
        [...active.values()]
          .filter((job) => !provider || job.owner === provider)
          .map((job) => job.close()),
      );
    },
  };
}
export type InlineEdit = Pick<
  ReturnType<typeof createInlineEdit>,
  "capabilities" | "prepare"
>;
