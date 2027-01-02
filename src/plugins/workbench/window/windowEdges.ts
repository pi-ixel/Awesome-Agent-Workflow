import type { StoreApi } from "zustand";
import type { WindowResizeDirection } from "../../host/types.ts";

const cursors = {
  North: "n-resize", South: "s-resize", East: "e-resize", West: "w-resize",
  NorthWest: "nw-resize", NorthEast: "ne-resize", SouthWest: "sw-resize", SouthEast: "se-resize",
};

// client 坐标已随 Windows DPI 缩放。角区为完整的 16 × 16 方块。
export function windowEdge(x: number, y: number, width: number, height: number): WindowResizeDirection | null {
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const horizontal = x < 16 ? "West" : x >= width - 16 ? "East" : "";
  const vertical = y < 16 ? "North" : y >= height - 16 ? "South" : "";
  if (horizontal && vertical) return `${vertical}${horizontal}`;
  if (x < 12 || x >= width - 12) return horizontal || null;
  if (y < 12 || y >= height - 12) return vertical || null;
  return null;
}

export function observeWindowEdges(
  maximized: StoreApi<boolean>,
  start: (direction: WindowResizeDirection) => void,
) {
  let current: HTMLElement | undefined;
  let previous = "";
  function clear() {
    if (current) current.style.cursor = previous;
    current = undefined;
  }
  function hit(event: PointerEvent) {
    if (maximized.getState() || document.fullscreenElement) return null;
    const direction = windowEdge(event.clientX, event.clientY, window.innerWidth, window.innerHeight);
    if (!direction || !(event.target instanceof Element)) return null;
    if (event.target.closest("button, a, input, textarea, select, [contenteditable=true], [role=button], [role=separator]")) return null;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return null;
    if (target.offsetWidth - target.clientWidth > 2 || target.offsetHeight - target.clientHeight > 2) {
      const rect = target.getBoundingClientRect();
      if (event.clientX >= rect.left + target.clientLeft + target.clientWidth ||
        event.clientY >= rect.top + target.clientTop + target.clientHeight) return null;
    }
    return { target, direction };
  }
  function move(event: PointerEvent) {
    const found = event.buttons ? null : hit(event);
    if (current !== found?.target) clear();
    if (!found) return;
    if (!current) {
      current = found.target;
      previous = current.style.cursor;
    }
    current.style.cursor = cursors[found.direction];
  }
  function down(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    const found = hit(event);
    if (!found) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clear();
    start(found.direction);
  }
  const unsubscribe = maximized.subscribe(clear);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("blur", clear);
  document.documentElement.addEventListener("pointerleave", clear);
  return () => {
    unsubscribe();
    clear();
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerdown", down, true);
    window.removeEventListener("blur", clear);
    document.documentElement.removeEventListener("pointerleave", clear);
  };
}
