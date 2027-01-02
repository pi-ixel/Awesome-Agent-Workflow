import type { ChatWidth } from "../../types.ts";

export const chatWidthOptions: readonly { value: ChatWidth; label: string }[] =
  [
    { value: "standard", label: "标准" },
    { value: "wide", label: "宽" },
    { value: "full", label: "全宽" },
  ];

export function chatWidthClassOf(width: ChatWidth): string {
  if (width === "wide") return "max-w-6xl";
  if (width === "full") return "max-w-none";
  return "max-w-4xl";
}

/** 提问导航在左边时，内容列让出的位置。 */
export const queryRailInsetClass =
  "pl-[clamp(0px,calc(100cqw_-_816px),max(28px,calc(var(--ui-icon-unit)*36_-_8px)))]";
