/** 页面停在哪：离开再回来、重启之后仍是这里。 */
import { createStore } from "zustand/vanilla";
import type { ConfigTab } from "../bots/config.ts";
import { mainThread } from "../threads/threads.ts";

export type SupervisorPage =
  | "chat"
  /** 一个 Bot 手上的工作。 */
  | "works"
  | "settings"
  | "create"
  | "inbox"
  | "records";
/** 每个 Bot 都有的五页，Supervisor 多两页。 */
export type SettingsTab = ConfigTab | "team" | "general";

export interface KeptPlace {
  readonly project: string;
  readonly isOpen: boolean;
  /** 换之前默认看的那个；默认的变了，换的就不再算数。 */
  readonly instead: string;
}

export interface SupervisorView {
  readonly page: SupervisorPage;
  /** 对话页上是哪段对话；某个 Bot 的主对话就是它的编号。 */
  readonly threadId: string;
  /** 工作页和设置页上是哪个 Bot；main 是 Supervisor。 */
  readonly botId: string;
  /** 每段对话的右侧边栏看哪个项目；没换过、也没开着面板的不记。 */
  readonly places: Readonly<Record<string, KeptPlace>>;
  /** 新建 Bot 时右边的配置预览。 */
  readonly previewWidth: number | undefined;
  readonly settingsTab: SettingsTab;
  /** 侧栏里哪些项目收着，键是项目路径；没有的还没定过。 */
  readonly folded: Readonly<Record<string, boolean>>;
  /** 记录页只看这个对话的。 */
  readonly recordsOf: string | null;
  /** 刚记下、改过的事项，短暂标出来。 */
  readonly highlighted: string | null;
  /** 没做成的操作和原因。 */
  readonly error: string;
}

const pages: readonly SupervisorPage[] = [
  "chat",
  "works",
  "settings",
  "create",
  "inbox",
  "records",
];

const parseFolded = (value: unknown): Readonly<Record<string, boolean>> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
        ),
      )
    : {};

const parsePlaces = (value: unknown): SupervisorView["places"] =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, KeptPlace] => {
          const kept = entry[1] as Partial<KeptPlace> | null;
          return (
            typeof kept?.project === "string" &&
            typeof kept.instead === "string"
          );
        }),
      )
    : {};

export function createView(raw: string | null) {
  let saved: Readonly<Record<string, unknown>> = {};
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    if (typeof value === "object" && value !== null)
      saved = value as Readonly<Record<string, unknown>>;
  } catch {
    // 界面状态坏了就从头开始。
  }
  return createStore<SupervisorView>(() => ({
    page: pages.find((page) => page === saved.page) ?? "chat",
    threadId:
      typeof saved.threadId === "string" && saved.threadId
        ? saved.threadId
        : mainThread,
    botId:
      typeof saved.botId === "string" && saved.botId ? saved.botId : mainThread,
    places: parsePlaces(saved.places),
    previewWidth:
      typeof saved.previewWidth === "number" ? saved.previewWidth : undefined,
    settingsTab: "position",
    folded: parseFolded(saved.folded),
    recordsOf: null,
    highlighted: null,
    error: "",
  }));
}
export type ViewStore = ReturnType<typeof createView>;

export const serializeView = ({
  page,
  threadId,
  botId,
  places,
  previewWidth,
  folded,
}: SupervisorView) =>
  JSON.stringify({
    page,
    threadId,
    botId,
    places,
    previewWidth,
    folded,
  });
