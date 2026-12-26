import { createContext } from "react";

/** 独立页面没有可见的项目浏览器，网页链接由页面宿主接管。 */
export const MarkdownSystemBrowser = createContext<
  ((url: string) => Promise<void>) | undefined
>(undefined);
