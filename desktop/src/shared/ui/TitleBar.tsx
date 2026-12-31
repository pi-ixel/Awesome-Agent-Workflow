import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** 顶栏里留给当前页面的位置；null 是还没挂上，undefined 是页面不在应用外框里。 */
export const TitleBarSlot = createContext<HTMLElement | null | undefined>(
  undefined,
);

/** 页面的标题和操作：写在页面里，显示在应用顶栏上；单独渲染页面时自成一行。 */
export function TitleBar({ children }: { readonly children: ReactNode }) {
  const slot = useContext(TitleBarSlot);
  if (slot !== undefined) return slot && createPortal(children, slot);
  return (
    <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-line px-3 py-2">
      {children}
    </header>
  );
}
