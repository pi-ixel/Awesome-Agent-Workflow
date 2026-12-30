import { combinedTurn } from "./turnUsage.ts";
import type { MessageUsage } from "../../../contracts/agent/session.ts";
import {
  asRecord,
  asString,
  nonnegativeInteger,
} from "../../../shared/valueGuards.ts";
import type { SessionItem, UserMessageItem } from "./types.ts";
import {
  recordUsage,
  type UsageScope,
  type UsageStart,
} from "../usage/service.ts";

/** 快照可跨版本重放。保留可核实的分项，不将缺项或非法值转换成 0。 */
export function readMessageUsage(record: Readonly<Record<string, unknown>>) {
  const messageId = asString(record.messageId);
  if (!messageId) return {};
  const messageUsage: MessageUsage[] = [];
  if (Array.isArray(record.messageUsage)) {
    for (const value of record.messageUsage as unknown[]) {
      const sample = asRecord(value);
      const id = asString(sample?.messageId);
      const stepId = asString(sample?.stepId);
      const modelId = asString(sample?.modelId);
      const scope = sample?.scope;
      if (
        !sample ||
        !id ||
        (scope !== "message" &&
          scope !== "turn" &&
          scope !== "session" &&
          !(scope === "step" && stepId))
      )
        continue;
      messageUsage.push({
        scope,
        messageId: id,
        ...(scope === "step" && stepId && { stepId }),
        ...(modelId && { modelId }),
        ...(nonnegativeInteger(sample.inputTokens) && {
          inputTokens: sample.inputTokens,
        }),
        ...(nonnegativeInteger(sample.outputTokens) && {
          outputTokens: sample.outputTokens,
        }),
        ...(nonnegativeInteger(sample.cachedReadTokens) && {
          cachedReadTokens: sample.cachedReadTokens,
        }),
        ...(nonnegativeInteger(sample.cachedWriteTokens) && {
          cachedWriteTokens: sample.cachedWriteTokens,
        }),
        ...((scope === "turn" || scope === "message") &&
          nonnegativeInteger(sample.totalTokens) && {
            totalTokens: sample.totalTokens,
          }),
        ...(nonnegativeInteger(sample.startedAt) && {
          startedAt: sample.startedAt,
        }),
        ...(nonnegativeInteger(sample.endedAt) && { endedAt: sample.endedAt }),
      });
    }
  }
  return { messageId, ...(messageUsage.length && { messageUsage }) };
}

/** 身份来自协议消息和步骤，与时间、正文、列表下标无关。新数据缺少的分项沿用旧值。 */
export function mergeMessageUsage(
  previous: readonly MessageUsage[] = [],
  incoming: readonly MessageUsage[],
): readonly MessageUsage[] {
  let samples = previous;
  for (const sample of incoming) {
    const sameMessage = (entry: MessageUsage) =>
      entry.messageId === sample.messageId;
    const isOnlyModel = (entry: MessageUsage) =>
      entry.scope === "message" &&
      entry.inputTokens === undefined &&
      entry.outputTokens === undefined &&
      entry.cachedReadTokens === undefined &&
      entry.cachedWriteTokens === undefined;
    if (sample.scope === "step") {
      if (
        samples.some(
          (entry) =>
            sameMessage(entry) && entry.scope !== "step" && !isOnlyModel(entry),
        )
      )
        continue;
      if (samples.some((entry) => sameMessage(entry) && isOnlyModel(entry)))
        samples = samples.filter(
          (entry) => !sameMessage(entry) || !isOnlyModel(entry),
        );
    } else if (
      isOnlyModel(sample) &&
      samples.some((entry) => sameMessage(entry) && entry.scope === "step")
    )
      continue;
    if (
      sample.scope !== "step" &&
      samples.some((entry) => sameMessage(entry) && entry.scope === "step")
    )
      samples = samples.filter(
        (entry) => !sameMessage(entry) || entry.scope !== "step",
      );
    const index = samples.findIndex(
      (entry) => sameMessage(entry) && entry.stepId === sample.stepId,
    );
    if (index < 0) {
      samples = [...samples, sample];
      continue;
    }
    const saved = samples[index]!;
    if (saved.scope === "turn" && sample.scope !== "turn") continue;
    if (
      saved.scope === sample.scope &&
      Object.entries(sample).every(
        ([key, value]) => value === saved[key as keyof MessageUsage],
      )
    )
      continue;
    const next = samples.slice();
    next[index] =
      saved.scope !== sample.scope ? sample : { ...saved, ...sample };
    samples = next;
  }
  return samples;
}

export function applyMessageUsage(
  items: readonly SessionItem[],
  userMessageId: string,
  usage: MessageUsage,
) {
  let index = items.length - 1;
  for (; index >= 0; index--) {
    const current = items[index];
    if (current?.kind === "user" && current.messageId === userMessageId) break;
  }
  const item = items[index];
  if (item?.kind !== "user") return items;
  const messageUsage = mergeMessageUsage(item.messageUsage, [usage]);
  if (item.messageUsage === messageUsage) return items;
  const updated = items.slice();
  updated[index] = { ...item, messageUsage };
  return updated;
}

export function wholeTurnUsage(item: UserMessageItem) {
  if (item.turnUsage) return;
  return combinedTurn(item.messageUsage);
}

/** 实时和历史共用统计表的会话 + 用户消息主键。不能把未核实的提供商带到旧模型归一化。 */
export function recordMessageUsage(
  scope: UsageScope,
  user: UserMessageItem,
  status: "completed" | "failed" | "cancelled",
  start?: UsageStart,
  actualModel?: string,
) {
  const whole = wholeTurnUsage(user);
  const startedAt = start?.startedAt ?? whole?.startedAt;
  if (!user.messageId || startedAt === undefined || user.turnUsage) return;
  const model = whole
    ? whole.modelId
    : (actualModel ?? user.messageUsage?.at(-1)?.modelId);
  recordUsage(
    scope,
    { turn: "message:" + user.messageId, startedAt, selectedModel: null },
    {
      status,
      endedAt:
        whole?.endedAt !== undefined && whole.endedAt >= startedAt
          ? whole.endedAt
          : undefined,
      actualModel: model && /^[^/]+\/.+/.test(model) ? model : undefined,
      usage: whole?.totalTokens !== undefined ? whole : undefined,
    },
  );
}

/** 仅完整、已提交的历史可以补统计。缺少归属时间、总量或已在本机计过的轮次跳过。 */
export function backfillMessageUsage(
  scope: UsageScope,
  items: readonly SessionItem[],
  saved: readonly SessionItem[],
) {
  const measured = new Set(
    saved.flatMap((item) =>
      item.kind === "user" &&
      item.messageId &&
      (item.turnUsage || wholeTurnUsage(item)?.totalTokens !== undefined)
        ? [item.messageId]
        : [],
    ),
  );
  for (const item of items) {
    if (item.kind !== "user" || !item.messageId || measured.has(item.messageId))
      continue;
    const usage = wholeTurnUsage(item);
    if (
      usage?.totalTokens === undefined ||
      usage.startedAt === undefined ||
      usage.endedAt === undefined ||
      usage.endedAt < usage.startedAt
    )
      continue;
    measured.add(item.messageId);
    // 历史的读取方式不能证明当时的执行方式。原生消息 ID 与已有明细对齐后再汇总。
    recordMessageUsage(
      scope.runtimeId ? { ...scope, runtimeId: "unknown" } : scope,
      item,
      "completed",
    );
  }
}
