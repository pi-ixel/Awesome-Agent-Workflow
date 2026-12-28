/** 页面停在哪：离开再回来、重启之后仍是这里。 */
import { createStore } from "zustand/vanilla";
import { mainThread } from "../threads/threads.ts";

export type SupervisorPage = "chat" | "inbox" | "records" | "settings";
export type SettingsTab = "asks" | "rules" | "schedules" | "general";

export interface SupervisorView {
  readonly page: SupervisorPage;
  /** 对话页上是哪段对话。 */
  readonly threadId: string;
  /** 事项的进展展开着。 */
  readonly isPanelOpen: boolean;
  readonly panelWidth: number | undefined;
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
  "inbox",
  "records",
  "settings",
];

const parseFolded = (value: unknown): Readonly<Record<string, boolean>> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
        ),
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
    isPanelOpen: saved.isPanelOpen === true,
    panelWidth:
      typeof saved.panelWidth === "number" ? saved.panelWidth : undefined,
    settingsTab: "asks",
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
  isPanelOpen,
  panelWidth,
  folded,
}: SupervisorView) =>
  JSON.stringify({ page, threadId, isPanelOpen, panelWidth, folded });
