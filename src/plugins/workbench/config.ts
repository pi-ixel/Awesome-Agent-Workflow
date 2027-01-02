import type { WorkbenchAppearancePreferences } from "./types.ts";
import type { Language } from "../../shared/i18n.ts";

/** The English dictionary is partial, so only Chinese appears in the selector. */
export const languageOptions: readonly { readonly value: Language; readonly label: string }[] = [
  { value: "zh-CN", label: "中文" },
];

/**
 * 界面字号控制（复刻 ZCode 的方案）：
 *
 * 全站字号刻度不是一堆固定 px,而是挂在一个基准变量 `--ui-font-size` 上
 * （index.css 的 text-2xs/xs/sm/md/title 全部 calc 派生）。这里只负责该
 * 基准变量的取值与下发：
 *
 * - 取值范围 12–20px,取整夹取（越界/非法一律回落默认 14）；
 * - Workbench 写入根变量供文字和图标读取，间距和圆角沿用 rem 基准。
 */

export const DEFAULT_UI_FONT_SIZE_PX = 14;
export const MIN_UI_FONT_SIZE_PX = 12;
export const MAX_UI_FONT_SIZE_PX = 20;

export const defaultAppearance: WorkbenchAppearancePreferences = {
  theme: "dark",
  glassEnabled: false,
  language: "zh-CN",
  uiFontSize: DEFAULT_UI_FONT_SIZE_PX,
  fileTreePosition: "right",
};

export const appearanceFields = ["theme", "glassEnabled", "language", "uiFontSize", "fileTreePosition"] as const;

export const FILE_TREE_POSITION_SETTING_ID = "settings-file-tree-position";

/** 非法/越界值一律取整夹取回合法区间（NaN 回落默认 14）。 */
export function normalizeUiFontSizePx(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(
        MAX_UI_FONT_SIZE_PX,
        Math.max(MIN_UI_FONT_SIZE_PX, Math.round(value)),
      )
    : DEFAULT_UI_FONT_SIZE_PX;
}
