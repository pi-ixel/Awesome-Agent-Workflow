import {
  createContext,
  useContext,
  useLayoutEffect,
  type RefObject,
} from "react";

/** 工具只保存可重建视图的定位信息。每个标签随所属会话独立恢复。 */
export interface PanelLocation {
  read(name: string, tab?: string): string | undefined;
  save(name: string, value: string, tab?: string): void;
}
export const PanelLocationContext = createContext<PanelLocation | undefined>(
  undefined,
);
export const usePanelLocation = () => useContext(PanelLocationContext);

export function usePanelScroll(
  ref: RefObject<HTMLElement | null>,
  slot: string,
  ready: boolean,
) {
  const location = usePanelLocation();
  useLayoutEffect(() => {
    const node = ref.current;
    if (!ready || !location || !node) return;
    const top = Number(location.read(slot));
    if (Number.isFinite(top) && top > 0) node.scrollTop = top;
    let timer: number | undefined;
    const save = () => location.save(slot, String(node.scrollTop));
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 150);
    };
    node.addEventListener("scroll", schedule);
    window.addEventListener("pagehide", save);
    return () => {
      node.removeEventListener("scroll", schedule);
      window.removeEventListener("pagehide", save);
      window.clearTimeout(timer);
      save();
    };
  }, [ref, location, slot, ready]);
}
