// 仅在开发者显式 performance.mark("aaw:acp:trace") 后采集首段耗时。
// 元数据不进入会话快照，也不记录正文、项目路径或会话标识。
const timings = new WeakMap<
  object,
  {
    received: number;
    dispatched: number;
    published: number;
  }
>();

export function startStreamTiming(received?: number) {
  if (
    received === undefined ||
    !performance.getEntriesByName?.("aaw:acp:trace", "mark").length
  )
    return;
  const dispatched = performance.now();
  return (item: object) => {
    timings.set(item, { received, dispatched, published: performance.now() });
  };
}

export function measureStreamCommit(item: object) {
  const timing = timings.get(item);
  if (!timing || typeof requestAnimationFrame !== "function") return;
  timings.delete(item);
  const committed = performance.now();
  requestAnimationFrame(() => {
    const name = "aaw:acp:first-frame";
    // 下一帧回调是绘制前的时间点，并非显示器实际呈现时间。
    performance.measure(name, {
      start: timing.received,
      end: performance.now(),
      detail: {
        dispatchMs: timing.dispatched - timing.received,
        storeMs: timing.published - timing.dispatched,
        reactMs: committed - timing.published,
      },
    });
    performance.clearMeasures(name);
  });
}
