/** 未启用的能力有没有被使用：应用看得到 Agent 做过的每一步，据此核对，不听它自己说。 */
import { createStore } from "zustand/vanilla";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import { commandsIn } from "../agent/stops.ts";
import { isLooking } from "../works/lookOnly.ts";
import { hasTool, mainBot, type Bot } from "./model.ts";

export interface Breach {
  readonly threadId: string;
  readonly at: number;
  /** 做了什么，给人看的一句。 */
  readonly text: string;
}

const kept = 50;
const shownChars = 120;
const writingKinds: ReadonlySet<unknown> = new Set(["edit", "delete", "move"]);
const clip = (text: string) =>
  text.length > shownChars ? `${text.slice(0, shownChars)}…` : text;

type Step = Extract<SessionEvent, { type: "tool_call" | "tool_call_update" }>;

/** 这一步用了哪项未启用的能力；没有时为空。 */
export function breachOf(
  bot: Bot,
  step: Pick<Step, "kind" | "title" | "rawInput">,
): string {
  if (bot.id === mainBot) return "";
  if (writingKinds.has(step.kind) && !hasTool(bot, "files"))
    return `写入了文件：${clip(step.title?.trim() || "未说明位置")}`;
  if (step.kind !== "execute" || hasTool(bot, "commands")) return "";
  const [command] = commandsIn(step).filter((text) => !isLooking(text));
  return command ? `运行了命令：${clip(command.trim())}` : "";
}

export function createBreaches(deps: {
  readonly botOf: (threadId: string) => Bot;
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const store = createStore<readonly Breach[]>(() => []);
  /** 各段对话这一轮从什么时候开始。 */
  const startedAt = new Map<string, number>();
  const known = new Map<string, Pick<Step, "kind" | "title" | "rawInput">>();
  return {
    store,
    started: (threadId: string) => startedAt.set(threadId, now()),
    observe(threadId: string, event: SessionEvent) {
      if (event.type !== "tool_call" && event.type !== "tool_call_update")
        return;
      const key = `${event.sessionId}#${event.toolCallId}`;
      const before = known.get(key);
      // 之后的更新只带变了的几项。
      const step = {
        kind: event.kind ?? before?.kind,
        title: event.title ?? before?.title,
        rawInput: event.rawInput ?? before?.rawInput,
      };
      known.set(key, step);
      if (event.status !== "completed" && event.status !== "failed") return;
      known.delete(key);
      // 被拒绝或没做成的不算。
      const text =
        event.status === "completed"
          ? breachOf(deps.botOf(threadId), step)
          : "";
      if (text)
        store.setState(
          (list) => [...list.slice(1 - kept), { threadId, at: now(), text }],
          true,
        );
    },
    /** 最近一轮里越界的几步。 */
    latest: (threadId: string): readonly string[] => [
      ...new Set(
        store
          .getState()
          .filter(
            (item) =>
              item.threadId === threadId &&
              item.at >= (startedAt.get(threadId) ?? 0),
          )
          .map(({ text }) => text),
      ),
    ],
  };
}

export type Breaches = ReturnType<typeof createBreaches>;
