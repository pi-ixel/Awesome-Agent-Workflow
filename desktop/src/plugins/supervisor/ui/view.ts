/** 页面停在哪：离开再回来、重启之后仍是这里。 */
import { createStore } from "zustand/vanilla";
import { mainThread } from "../threads/threads.ts";

export type SupervisorPage = "chat" | "schedules" | "records" | "settings";

export interface SupervisorView {
  readonly page: SupervisorPage;
  /** 对话页上是哪段对话。 */
  readonly threadId: string;
  readonly isPanelOpen: boolean;
  readonly panelWidth: number | undefined;
  /** 上次看简报的时间，和这次开始看时的起点。 */
  readonly seenAt: number;
  /** 记录页只看这个对话的。 */
  readonly recordsOf: string | null;
  /** 刚记下、改过的事项，短暂标出来。 */
  readonly highlighted: string | null;
  /** 没做成的操作和原因。 */
  readonly error: string;
}

const pages: readonly SupervisorPage[] = [
  "chat",
  "schedules",
  "records",
  "settings",
];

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
    isPanelOpen: saved.isPanelOpen !== false,
    panelWidth:
      typeof saved.panelWidth === "number" ? saved.panelWidth : undefined,
    seenAt: typeof saved.seenAt === "number" ? saved.seenAt : 0,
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
  seenAt,
}: SupervisorView) =>
  JSON.stringify({ page, threadId, isPanelOpen, panelWidth, seenAt });
