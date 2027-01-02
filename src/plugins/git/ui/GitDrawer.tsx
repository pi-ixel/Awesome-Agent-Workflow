import type { ReactNode, Ref } from "react";
import { EdgeDrawer } from "../../../shared/ui/controls/EdgeDrawer.tsx";
import { useLayoutMotion } from "../../../shared/ui/controls/useLayoutMotion.ts";

export function GitDrawer({ open, overlay, width, label, drawerRef, children }: {
  open: boolean;
  overlay: boolean;
  width: string;
  label: string;
  drawerRef?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  const moving = useLayoutMotion(open, { scope: overlay ? "overlay" : "inline" });
  if (!open && !moving) return null;
  return (
    <>
      {/* Reserve space once. Only the drawer translates during the transition. */}
      {open && !overlay && <div aria-hidden className="shrink-0" style={{ width }} />}
      <EdgeDrawer
        side="right"
        drawerRef={drawerRef}
        open={open}
        visible
        sliding={moving}
        aria-label={label}
        style={{ width }}
        className={`min-h-0 min-w-0 flex-col overflow-auto border-l border-line bg-base ${overlay ? "z-30 shadow-floating" : "z-10"}`}
      >
        {children}
      </EdgeDrawer>
    </>
  );
}
