import { expect, it } from "vitest";
import { inspectRounds } from "../../../src/plugins/trace/model/inspector.ts";
import {
  buildTrace,
  type Step,
} from "../../../src/plugins/trace/model/index.ts";
import { parseChrysTrace } from "../../../src/plugins/trace/chrys/model.ts";
import { chrysFixture } from "./chrysFixture.ts";

function call(
  source: string,
  round: string,
  id: string,
  input: number,
  cache: number,
): Step {
  return {
    source,
    round,
    id: source + id,
    title: id,
    tools: [],
    rows: [
      {
        source,
        row: { at: 0, type: "assistant", fingerprint: "test", messageId: id },
      },
    ],
    usage: {
      input_tokens: input,
      output_tokens: 0,
      cache_read_input_tokens: cache,
    },
    metric: { at: 0, type: "metric", fingerprint: "test", duration_ms: 500 },
  };
}
it("合并同轮子代理，保留真实零；并行执行跨度和累计耗时分别计算", () => {
  const model = buildTrace(new Map());
  model.rounds.push({ ...model.orphan, id: "r1", title: "第一轮" });
  const a = call("main", "r1", "a", 100, 80),
    b = call("agent-x", "r1", "a", 300, 60);
  a.start = 1000;
  b.start = 1100;
  model.steps.push(a, b);
  const [row] = inspectRounds(model, true);
  expect(row?.steps).toEqual([a, b]);
  expect(row?.totals).toEqual({ input: 400, output: 0, total: 400 });
  expect(row?.cached).toBe(140);
  expect(row?.elapsed).toBe(1000);
  expect(row!.end - row!.start).toBe(600);
  expect(inspectRounds(model, false)[0]?.cached).toBeUndefined();
});
it("缺少缓存保留用量，缺少轮次和重复调用不混入已统计轮次", () => {
  const model = buildTrace(new Map());
  model.rounds.push(
    { ...model.orphan, id: "a", title: "重复调用" },
    { ...model.orphan, id: "b", title: "无缓存" },
  );
  const a = call("main", "a", "x", 100, 0),
    b = call("main", "b", "y", 12, 0);
  delete b.usage!.cache_read_input_tokens;
  model.steps.push(a, b, { ...a, round: "", id: "orphan" });
  const [first, second, orphan] = inspectRounds(model, true);
  expect(first?.totals).toBeUndefined();
  expect(orphan?.label).toBe("未归属");
  expect(orphan?.totals).toBeUndefined();
  expect(second?.totals?.input).toBe(12);
  expect(second?.cached).toBeUndefined();
  expect(second?.start).toBe(Infinity);
});
it("Chrys 单独的完成事件按结束时间与实测耗时还原调用区间", () => {
  const archive = chrysFixture();
  const events = [
    {
      event_type: "model.exchange.finished",
      operation_id: "exchange",
      turn_id: "round5",
      actor: { role: "main" },
      occurred_at: "2026-11-30T00:00:01.000Z",
      payload: { duration_ms: 824 },
    },
  ];
  const { model } = parseChrysTrace({ ...archive, events }, "test");
  const exchange = model.steps.find((s) => s.metric?.duration_ms === 824)!;
  expect(exchange.start).toBe(Date.parse("2026-11-30T00:00:00.176Z"));
});
