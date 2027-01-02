/** ZCode 3c5b2276 sidePaneLayout：默认 45%，窗口变化时保留用户比例。 */
export const DEFAULT_PANEL_RATIO = 0.45;
export const PANEL_MIN_PX = 300;
export const CHAT_MIN_PX = 320;
export function resolvePanelLayout(
  available: number,
  ratio = DEFAULT_PANEL_RATIO,
) {
  const maximum = Math.max(PANEL_MIN_PX, available - CHAT_MIN_PX);
  const width = Math.round(
    Math.min(maximum, Math.max(PANEL_MIN_PX, available * ratio)),
  );
  return { width, maximum, overlay: available < PANEL_MIN_PX + CHAT_MIN_PX };
}

/** 主区保持双栏时，只有聊天和工具栏都到最小宽度，才限制左栏。 */
export function sidebarDragMaximum(maximum: number, current: number, workspace: number) {
  return Math.min(maximum, Math.max(current, Math.floor(current + workspace - PANEL_MIN_PX - CHAT_MIN_PX)));
}
