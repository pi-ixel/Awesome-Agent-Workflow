import { useState } from "react";
import { useWorkbenchUiValue } from "./bindings/layoutView.ts";

import type { SidebarFooterProps } from "../types.ts";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { SettingsIcon, SparkleIcon } from "../../../shared/ui/icons.tsx";
import {
  ActionButton,
  keyboardFocusClass,
} from "../../../shared/ui/controls.tsx";

export function SidebarFooter({ badge, menuEntries }: SidebarFooterProps) {
  const toggleOverlay = useWorkbenchUiValue((state) => state.toggleOverlay);
  const { menu, open, dismiss } = useMenuController();
  const [loadedAvatar, setLoadedAvatar] = useState<string>();
  const avatarUrl = badge?.avatarUrl;

  function toggleFooterMenu(trigger: HTMLButtonElement): void {
    if (menu !== null && !menu.closing) {
      dismiss();
      return;
    }
    const entries: readonly ContextMenuEntry[] = [
      {
        // 诊断已并入设置页「诊断」页签（原菜单诊断项移除），设置打开后
        // 可直接切到该页签
        id: "settings",
        label: "设置",
        icon: <SettingsIcon className="ui-icon-16" />,
        onSelect: () => {
          toggleOverlay("settings");
        },
      },
      ...(menuEntries ?? []),
    ];
    open("account", "账号菜单", entries, {
      trigger,
      side: "top",
      align: "start",
    });
  }

  return (
    <>
      <ActionButton
        tone="ghost"
        align="start"
        labelOverflow="truncate"
        data-rail-account=""
        type="button"
        aria-label="打开账号菜单"
        aria-description={badge?.tooltip}
        aria-haspopup="menu"
        aria-expanded={menu !== null && !menu.closing}
        data-hint={badge?.tooltip ?? "打开账号菜单"}
        onClick={(event) => {
          toggleFooterMenu(event.currentTarget);
        }}
        className={`min-h-9 min-w-0 gap-2.5 rounded-control px-1 text-ui-base font-normal transition-colors hover:bg-hover ${keyboardFocusClass}`}
        leadingIcon={
          <span
            aria-hidden="true"
            className={`grid size-7 shrink-0 place-items-center overflow-hidden rounded-pill ${badge ? "sidebar-account-avatar" : "bg-base text-ink"}`}
          >
            <span className="col-start-1 row-start-1 text-ui-sm font-semibold">
              {badge?.avatar || <SparkleIcon className="ui-icon-16" />}
            </span>
            {avatarUrl && (
              <img
                key={avatarUrl}
                src={avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                onLoad={() => setLoadedAvatar(avatarUrl)}
                onError={() => setLoadedAvatar(undefined)}
                className={`col-start-1 row-start-1 size-full object-cover ${loadedAvatar === avatarUrl ? "" : "invisible"}`}
              />
            )}
          </span>
        }
      >
        {badge?.name}
      </ActionButton>
      {menu !== null && (
        <ContextMenu
          entries={menu.entries}
          placement={menu.placement}
          trigger={menu.trigger}
          label={menu.label}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
    </>
  );
}

export default SidebarFooter;
