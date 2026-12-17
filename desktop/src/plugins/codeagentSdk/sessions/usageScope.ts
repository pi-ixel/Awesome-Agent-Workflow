import type { MessageUsage } from "../../../contracts/agent/session.ts";
import { nonnegativeInteger } from "../../../shared/valueGuards.ts";

/** 运行方核实的范围，不直接从服务报文接受。独立计量要求列齐本轮所有调用。 */
type Metering =
  | { kind: "message" }
  | { kind: "turn" }
  | { kind: "independent"; preceding: readonly MessageUsage[] }
  | {
      kind: "cumulative";
      counter: string;
      baseline?: { sessionId: string; counter: string; usage: MessageUsage };
    };

const metrics = [
  "inputTokens",
  "outputTokens",
  "cachedReadTokens",
  "cachedWriteTokens",
  "totalTokens",
] as const;

/** 只在调用方已核实范围时结算。总量与其他分项独立，绝不猜缓存是否已计入输入。 */
export function measureReply(
  sessionId: string,
  sample: MessageUsage,
  metering?: Metering,
): MessageUsage {
  if (sample.scope === "step") return sample;
  if (metering?.kind === "message") {
    // CodeAgent 的输入、输出、缓存读取、缓存写入为四个独立分项。
    // 一次调用可能分多次上报，等缺项补齐再求和，保留上游明确给出的总量。
    const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } =
      sample;
    if (
      sample.totalTokens !== undefined ||
      inputTokens === undefined ||
      outputTokens === undefined ||
      cachedReadTokens === undefined ||
      cachedWriteTokens === undefined
    )
      return sample;
    const totalTokens =
      inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens;
    return Number.isSafeInteger(totalTokens)
      ? { ...sample, totalTokens }
      : sample;
  }
  if (!metering) {
    const partial = { ...sample };
    delete partial.totalTokens;
    return { ...partial, scope: "message" };
  }
  if (metering.kind === "turn") return { ...sample, scope: "turn" };
  let modelId = sample.modelId;
  const result: Partial<Record<(typeof metrics)[number], number>> = {};
  if (metering.kind === "cumulative") {
    const { counter, baseline } = metering;
    if (
      !counter ||
      !baseline ||
      baseline.sessionId !== sessionId ||
      baseline.usage.messageId === sample.messageId ||
      baseline.counter !== counter
    )
      return { ...sample, scope: "session" };
    for (const key of metrics) {
      const before = baseline.usage[key];
      const after = sample[key];
      if (before === undefined || after === undefined) continue;
      if (
        !nonnegativeInteger(before) ||
        !nonnegativeInteger(after) ||
        after < before
      )
        return { ...sample, scope: "session" };
      result[key] = after - before;
    }
  } else {
    const messages = new Map<string, MessageUsage>();
    for (const entry of [...metering.preceding, sample]) {
      if (entry.scope === "step") continue;
      if (entry.scope !== "message" || !entry.messageId)
        return measureReply(sessionId, sample);
      messages.set(entry.messageId, {
        ...messages.get(entry.messageId),
        ...entry,
      });
    }
    for (const entry of metering.preceding) {
      if (!messages.has(entry.messageId))
        return measureReply(sessionId, sample);
      if (entry.scope !== "step" && entry.modelId !== modelId)
        modelId = undefined;
    }
    for (const key of metrics) {
      let sum = 0;
      for (const entry of messages.values()) {
        const count = entry[key];
        if (!nonnegativeInteger(count) || !nonnegativeInteger(sum + count)) {
          sum = -1;
          break;
        }
        sum += count;
      }
      if (sum >= 0) result[key] = sum;
    }
  }
  return {
    scope: "turn",
    messageId: sample.messageId,
    ...result,
    ...(modelId && { modelId }),
    ...(sample.startedAt !== undefined && { startedAt: sample.startedAt }),
    ...(sample.endedAt !== undefined && { endedAt: sample.endedAt }),
  };
}
