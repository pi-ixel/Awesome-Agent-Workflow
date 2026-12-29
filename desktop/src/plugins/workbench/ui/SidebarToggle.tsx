import { useWorkbenchShortcuts } from "./bindings/react.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { keyboardFocusClass } from "../../../shared/ui/controls.tsx";
import { readWorkbenchUi, useWorkbenchLayout } from "./bindings/layoutView.ts";
import { ChevronsLeftIcon } from "../../../shared/ui/icons.tsx";

export function SidebarToggle({ collapsed }: { readonly collapsed: boolean }) {
  const workbenchLayout = useWorkbenchLayout();
  const shortcuts = useWorkbenchShortcuts();
  const key = shortcuts?.label("global.toggleSidebar");
  return (
    <IconButton
      type="button"
      iconSize="compact"
      placement="top"
      aria-label="展开/收起侧边栏"
      aria-controls="workbench-sidebar"
      aria-expanded={!collapsed}
      data-sidebar-toggle={collapsed ? "collapsed" : "expanded"}
      data-hint={key ? "展开/收起侧边栏 · " + key : "展开/收起侧边栏"}
      onContextMenu={(event) => {
        if (!shortcuts) return;
        event.preventDefault();
        event.stopPropagation();
        shortcuts.open("global.toggleSidebar");
      }}
      onClick={(event) => {
        const trigger = event.currentTarget;
        readWorkbenchUi(workbenchLayout).toggleSidebarCollapsed();
        if (event.detail !== 0) return;
        const document = trigger.ownerDocument;
        const destination = collapsed ? "expanded" : "collapsed";
        document.defaultView?.requestAnimationFrame(() => {
          if (document.activeElement !== trigger && document.activeElement !== document.body) return;
          document.querySelector<HTMLButtonElement>(`[data-sidebar-toggle="${destination}"]`)?.focus();
        });
      }}
      className={`workspace-sidebar-toggle flex shrink-0 items-center justify-center rounded-control text-ink transition-colors hover:bg-hover hover:text-ink ${keyboardFocusClass} ${collapsed ? "" : "order-2 ml-1"}`}
    >
      <ChevronsLeftIcon className={collapsed ? "ui-icon-14 -scale-x-100" : "ui-icon-14"} />
    </IconButton>
  );
}

export default SidebarToggle;
