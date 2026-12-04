import {
  tokenTotals,
  toolStatus,
  type Step,
  type TraceModel,
} from "./index.ts";

export function inspectRounds(model: TraceModel, chrys: boolean) {
  const groups = new Map<string, Step[]>();
  const calls = new Map<string, number>();
  const identity = (step: Step) =>
    JSON.stringify([step.source, step.rows[0]?.row.messageId]);
  for (const step of model.steps) {
    const group = groups.get(step.round);
    if (group) group.push(step);
    else groups.set(step.round, [step]);
    const key = identity(step);
    calls.set(key, (calls.get(key) ?? 0) + 1);
  }
  const rounds = [...model.rounds];
  if (groups.has("") || model.agents.some((a) => !a.round))
    rounds.push(model.orphan);
  return rounds.map((round, i) => {
    const steps = groups.get(round.id) ?? [];
    // 有些 Chrys 步骤只记录了文件操作，没有模型交换。
    const exchanges = steps.filter((s) => s.rows.length || s.metric || s.usage);
    const unique =
      exchanges.length > 0 &&
      exchanges.every(
        (s) => s.rows[0]?.row.messageId && calls.get(identity(s)) === 1,
      );
    const totals = unique ? tokenTotals(exchanges) : undefined;
    // 目前只有 Chrys normalized.input_total 明确包含缓存读取。
    const cached =
      chrys &&
      totals &&
      exchanges.every(
        (s) =>
          s.usage?.cache_read_input_tokens != null &&
          s.usage.cache_read_input_tokens <= s.usage.input_tokens!,
      )
        ? exchanges.reduce(
            (sum, s) => sum + s.usage!.cache_read_input_tokens!,
            0,
          )
        : undefined;
    const elapsed =
      unique &&
      exchanges.every(
        (s) => s.metric?.duration_ms != null && s.metric.duration_ms >= 0,
      )
        ? exchanges.reduce((sum, s) => sum + s.metric!.duration_ms!, 0)
        : undefined;
    let start = round.started ?? Infinity,
      end = round.ended ?? -Infinity;
    for (const s of steps) {
      if (
        s.start == null ||
        !Number.isFinite(s.start) ||
        s.metric?.duration_ms == null ||
        s.metric.duration_ms < 0
      )
        continue;
      start = Math.min(start, s.start);
      end = Math.max(end, s.start + s.metric.duration_ms);
    }
    const numbers = new Map(steps.map((s, index) => [s.id, index + 1]));
    const failedSteps = steps.filter(
      (step) =>
        step.status === "failed" ||
        step.tools.some((tool) => toolStatus(tool, undefined) === "failed"),
    );
    return {
      round,
      steps,
      numbers,
      failedSteps,
      totals,
      cached,
      elapsed,
      start,
      end,
      label: round.id ? "第 " + (round.number ?? i + 1) + " 轮" : "未归属",
    };
  });
}
export type InspectorRound = ReturnType<typeof inspectRounds>[number];
