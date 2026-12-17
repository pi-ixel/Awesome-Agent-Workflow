import type {
  MessageUsage,
  PromptUsage,
} from "../../../contracts/agent/session.ts";

export interface TurnUsage extends PromptUsage {
  readonly basis: "prompt-total";
  readonly startsAtZero?: true;
}

export type TurnUsageDetails = Pick<
  TurnUsage,
  "inputTokens" | "outputTokens" | "totalTokens" | "cachedReadTokens"
> & { readonly cacheHitBasis?: "total" };

export type UsageBadgeData =
  TurnUsageDetails | { readonly samples: readonly MessageUsage[] };

export function sessionUsageDelta(
  current: TurnUsage,
  previous: TurnUsage | undefined,
): TurnUsageDetails | null {
  if (!previous && !current.startsAtZero) return null;
  const inputTokens = current.inputTokens - (previous?.inputTokens ?? 0);
  const outputTokens = current.outputTokens - (previous?.outputTokens ?? 0);
  const totalTokens = current.totalTokens - (previous?.totalTokens ?? 0);
  const cachedReadTokens =
    current.cachedReadTokens !== undefined &&
    (!previous || previous.cachedReadTokens !== undefined)
      ? current.cachedReadTokens - (previous?.cachedReadTokens ?? 0)
      : undefined;
  if (
    inputTokens < 0 ||
    outputTokens < 0 ||
    totalTokens < 0 ||
    (cachedReadTokens !== undefined && cachedReadTokens < 0)
  ) {
    return null;
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cachedReadTokens === undefined ? {} : { cachedReadTokens }),
    cacheHitBasis: "total",
  };
}

export function parseTurnUsage(value: unknown): TurnUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const valid = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (
    !valid(raw.inputTokens) ||
    !valid(raw.outputTokens) ||
    !valid(raw.totalTokens)
  )
    return undefined;
  return {
    basis: "prompt-total",
    inputTokens: raw.inputTokens,
    outputTokens: raw.outputTokens,
    totalTokens: raw.totalTokens,
    ...(valid(raw.cachedReadTokens)
      ? { cachedReadTokens: raw.cachedReadTokens }
      : {}),
    ...(raw.basis === "prompt-total" && raw.startsAtZero === true
      ? { startsAtZero: true }
      : {}),
  };
}

const measuredTurns = new WeakMap<readonly MessageUsage[], MessageUsage>();

// 用户轮次中的独立调用已按消息 ID 归并。整轮记录优先，不能再叠加消息或中间步骤。
export function combinedTurn(
  samples: readonly MessageUsage[] | undefined,
): MessageUsage | undefined {
  if (!samples?.length) return;
  const cached = measuredTurns.get(samples);
  if (cached) return cached;
  const whole = samples.find((s) => s.scope === "turn");
  if (whole) return whole;
  if (samples.some((s) => s.scope !== "message")) return;
  const rows = [...new Map(samples.map((s) => [s.messageId, s])).values()];
  const sum = (
    key:
      | "totalTokens"
      | "inputTokens"
      | "outputTokens"
      | "cachedReadTokens"
      | "cachedWriteTokens",
  ) => {
    let value = 0;
    for (const row of rows) {
      const field = row[key];
      if (
        field === undefined ||
        field < 0 ||
        !Number.isSafeInteger(value + field)
      )
        return;
      value += field;
    }
    return value;
  };
  const first = rows[0]!;
  const result: MessageUsage = {
    scope: "turn",
    messageId: first.messageId,
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    totalTokens: sum("totalTokens"),
    cachedReadTokens: sum("cachedReadTokens"),
    cachedWriteTokens: sum("cachedWriteTokens"),
    modelId: rows.every((row) => row.modelId === first.modelId)
      ? first.modelId
      : undefined,
    startedAt: first.startedAt,
    endedAt: rows.at(-1)?.endedAt,
  };
  measuredTurns.set(samples, result);
  return result;
}

export function addTurn(
  previous: TurnUsage | undefined,
  next: MessageUsage,
): TurnUsage | undefined {
  if (
    next.totalTokens === undefined ||
    next.inputTokens === undefined ||
    next.outputTokens === undefined
  )
    return;
  const read = next.cachedReadTokens;
  return {
    basis: "prompt-total",
    inputTokens: (previous?.inputTokens ?? 0) + next.inputTokens,
    outputTokens: (previous?.outputTokens ?? 0) + next.outputTokens,
    totalTokens: (previous?.totalTokens ?? 0) + next.totalTokens,
    ...(read !== undefined &&
      (!previous || previous.cachedReadTokens !== undefined) && {
        cachedReadTokens: (previous?.cachedReadTokens ?? 0) + read,
      }),
  };
}
