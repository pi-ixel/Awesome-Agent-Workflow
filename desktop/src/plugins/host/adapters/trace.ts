import type { TraceHost } from "../../../contracts/trace/types.ts";
import type { NativeInvoke } from "./invoke.ts";

export function createTraceHost(invoke: NativeInvoke): TraceHost {
  const read = <T>(request: object) =>
    invoke<T>("codeagent_trace", { request });
  type Detail = Awaited<ReturnType<TraceHost["detail"]>>;
  const pending = new Map<
    string,
    { indices: Set<number>; result: Promise<Record<number, Detail>> }
  >();
  return {
    archive: ({ cwd, sessionId }) => invoke("chrys_trace", { cwd, sessionId }),
    verify: (target, source, ranges) =>
      read({ ...target, source, ranges, action: "verify" }),
    sources: (target) => read({ ...target, action: "sources" }),
    page: (target, source, offset, limits) =>
      read({ ...target, source, offset, ...limits, action: "page" }),
    async detail(target, source, offset, fingerprint, block) {
      const request = {
        ...target,
        source,
        offset,
        fingerprint,
        action: "detail",
      };
      if (block === undefined) return read<Detail>(request);
      const key = JSON.stringify([
        target.cwd,
        target.sessionId,
        source,
        offset,
        fingerprint,
      ]);
      let batch = pending.get(key);
      if (!batch) {
        const indices = new Set<number>();
        // 同一次渲染展开的内容块共用一次原生读取，后续展开的详情仍按需读取。
        const result = Promise.resolve().then(() => {
          pending.delete(key);
          return read<Record<number, Detail>>({
            ...request,
            blocks: [...indices],
          });
        });
        batch = { indices, result };
        pending.set(key, batch);
      }
      batch.indices.add(block);
      const detail = (await batch.result)[block];
      if (!detail) throw new Error("内容块已不存在");
      return detail;
    },
  };
}
