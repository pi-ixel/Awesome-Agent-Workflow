import { createContext } from "react";
import type { ReplyQuote } from "../../composer/replyQuotes.ts";

/** 跳回引用的原文；只读的内嵌会话没有它，引用卡片就只展示不可点。 */
export const ReplyQuoteNavigation = createContext<
  ((quote: ReplyQuote) => void) | undefined
>(undefined);
