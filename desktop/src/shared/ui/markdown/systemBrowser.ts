import { createContext } from "react";

/** 独立页面没有可见的项目浏览器，网页链接由页面宿主接管。 */
export const MarkdownSystemBrowser = createContext<
  ((url: string) => Promise<void>) | undefined
>(undefined);

/** 正文里提到的文件怎么确认、怎么打开。 */
export interface ReplyFileActions {
  readonly verify?: (
    root: string,
    path: string,
    signal: AbortSignal,
  ) => Promise<{ path: string; kind: "file" | "directory" | "url" } | null>;
  readonly open?: (
    path: string,
    line?: number,
    anchor?: HTMLElement,
  ) => void | Promise<void>;
  /** 网页在页面自己的浏览器里打开；不给时由外层决定。 */
  readonly openUrl?: (url: string) => Promise<void>;
}

/** 独立页面能在自己里面看文件时由它接管，正文里只显示文件名；没有接管的，路径就只是字。 */
export const MarkdownPageFiles = createContext<ReplyFileActions | undefined>(
  undefined,
);
