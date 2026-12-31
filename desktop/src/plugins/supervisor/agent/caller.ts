import type { Bot } from "../bots/model.ts";
import type { ThreadTarget, TurnTrigger } from "../threads/threads.ts";

/** 一次工具调用来自哪段对话。 */
export interface Caller {
  readonly threadId: string;
  readonly target: ThreadTarget;
  /** 是哪个 Bot 在用；没有时是 Supervisor。 */
  readonly bot?: Bot;
  /** 在哪个事项的对话里；主对话和到点另开的为空。 */
  readonly matterId: string | null;
  /** 这一轮为什么开始，什么时候开始的。 */
  readonly turn?: TurnTrigger;
  readonly turnStartedAt?: number;
  /** 到点自动开始、用户还没来说过话。 */
  readonly isUnattended: boolean;
}

export type ToolArgs = Readonly<Record<string, unknown>>;

export const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
/** 一组文字；有的模型会把每条写成 { text }，一样认。 */
export const texts = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value
        .map((item) => text(item) || text(records([item])[0]?.text))
        .filter(Boolean)
    : [];
export const records = (value: unknown): readonly ToolArgs[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is ToolArgs =>
          typeof item === "object" && item !== null && !Array.isArray(item),
      )
    : [];
export const wholeOf = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value)))
    : undefined;
export const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;
