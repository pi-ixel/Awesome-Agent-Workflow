/** 每段对话开头交代它的话，和它上次说话之后有了什么变化。 */
import { assemble, type ThreadKind } from "../agent/content.ts";
import { askRules, type Ledger } from "../ledger/ledger.ts";
import { askQueue } from "../matters/asks.ts";
import {
  describeAsk,
  describeMatter,
  describeNews,
} from "../matters/describe.ts";
import { isOpen, type Matter } from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import { isRunThread } from "../schedules/conversation.ts";
import type { SettingsStore } from "../settings/settings.ts";
import { mainThread } from "./threads.ts";

/** 主对话换了新的一段时，提起多久以内结束的事项。 */
const recentMs = 3 * 24 * 60 * 60_000;

const kindOf = (threadId: string): ThreadKind =>
  threadId === mainThread ? "main" : isRunThread(threadId) ? "run" : "matter";

export function createBriefing({
  matters,
  ledger,
  settings,
  asking,
  askOf,
}: {
  readonly matters: Pick<MatterStore, "store" | "get">;
  readonly ledger: Pick<Ledger, "store">;
  readonly settings: Pick<SettingsStore, "store">;
  /** 停在等用户授权或回答的地方的对话。 */
  readonly asking: () => readonly string[];
  /** 首页上问他的那句话。 */
  readonly askOf: (matter: Matter) => string;
}) {
  const promptOf = (threadId: string) =>
    assemble(kindOf(threadId), settings.store.getState());
  return {
    rulesVersion: (threadId: string) => promptOf(threadId).version,
    preamble: (threadId: string, handover: string, hasRecord: boolean) => {
      const matter = matters.get(threadId);
      return [
        promptOf(threadId).text,
        ...(matter && !hasRecord
          ? [
              `这段对话只谈这一件事，现在的记录：\n${describeMatter(matter)}`,
              askRules(ledger.store.getState().permissions),
            ]
          : []),
        ...(handover ? [`前面说过的：\n${handover}`] : []),
      ].join("\n\n");
    },
    news: (threadId: string, since: number | undefined) => {
      const matter = matters.get(threadId);
      if (matter)
        return matter.updatedAt > (since ?? 0)
          ? `这件事现在的记录（你上次说话之后有变化，以这里为准）：\n${describeMatter(matter)}`
          : "";
      if (threadId !== mainThread) return "";
      const { items } = matters.store.getState();
      const from = since ?? Date.now() - recentMs;
      const [asked] = askQueue(items, asking());
      return [
        asked ? describeAsk(asked, askOf(asked)) : "",
        describeNews(
          items.filter(
            (item) =>
              item.updatedAt > from || (since === undefined && isOpen(item)),
          ),
          since,
        ),
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  };
}
