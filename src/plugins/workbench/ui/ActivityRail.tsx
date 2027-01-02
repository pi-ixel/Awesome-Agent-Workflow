import {
  IconButton,
  IconHoverProvider,
} from "../../../shared/ui/IconButton.tsx";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  useWorkbenchAppearance,
  useWorkbenchShortcuts,
} from "./bindings/react.ts";
import {
  CreditIcon,
  MoonIcon,
  SettingsIcon,
  SunIcon,
} from "../../../shared/ui/icons.tsx";
import { keyboardFocusClass } from "../../../shared/ui/controls.tsx";
import { BrandMark } from "../../../shared/ui/BrandMark.tsx";
import {
  SidebarFooterRow,
  sidebarFooterInset,
} from "../../../shared/ui/SidebarFooterRow.tsx";
import type { WorkbenchSnapshot } from "../types.ts";
import {
  readWorkbenchUi,
  useWorkbenchLayout,
  useWorkbenchUiValue,
} from "./bindings/layoutView.ts";

const iconButton = `grid shrink-0 place-items-center rounded-control text-ink-mute transition-colors hover:bg-hover hover:text-ink data-[active=true]:bg-(--color-selected) data-[active=true]:text-ink ${keyboardFocusClass}`;

const noUnread = () => 0;
const noSubscription = () => () => {};

function ActivityRailEntry({
  entry,
  selected,
  expanded,
}: {
  readonly entry: WorkbenchSnapshot["sidebar"][number];
  readonly selected: boolean;
  readonly expanded: boolean;
}) {
  const { id, label, Icon, hoverIconSrc, unread } = entry;
  const layout = useWorkbenchLayout();
  const count = useSyncExternalStore(
    unread?.subscribe ?? noSubscription,
    unread?.getCount ?? noUnread,
  );
  const description = count > 0 ? `${count} 项未读` : undefined;
  return (
    <IconButton
      iconSize="rail"
      className={`group/rail ${iconButton}`}
      aria-label={label}
      aria-description={description}
      aria-controls="workbench-sidebar"
      aria-expanded={selected && expanded}
      aria-current={selected ? "location" : undefined}
      data-active={selected}
      data-hint={description ? `${label} · ${description}` : label}
      onClick={() => {
        const state = readWorkbenchUi(layout);
        if (selected && expanded) state.toggleSidebarCollapsed();
        else state.openSidebar(id);
      }}
    >
      <span className="relative inline-flex">
        <Icon
          className={
            hoverIconSrc ? "ui-icon-18 group-hover/rail:hidden" : "ui-icon-18"
          }
        />
        {hoverIconSrc && (
          <img
            src={hoverIconSrc}
            alt=""
            className="ui-icon-18 hidden group-hover/rail:block"
            draggable={false}
          />
        )}
        {count > 0 && (
          <span className="pointer-events-none absolute -top-1.5 -right-1.5 z-10 inline-flex min-w-[1.25em] items-center justify-center rounded-pill bg-danger-solid px-0.5 text-ui-xs leading-tight font-semibold text-danger-solid-ink tabular-nums ring-1 ring-sidebar">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </span>
    </IconButton>
  );
}

export function ActivityRail({
  entries,
  selected,
  expanded,
  actions,
  notices,
  openUsage,
  account,
}: {
  readonly entries: WorkbenchSnapshot["sidebar"];
  readonly selected?: string;
  readonly expanded: boolean;
  readonly actions: ReactNode;
  readonly notices?: ReactNode;
  readonly openUsage?: () => void;
  readonly account: ReactNode;
}) {
  const layout = useWorkbenchLayout();
  const shortcuts = useWorkbenchShortcuts();
  const { appearance, preferences } = useWorkbenchAppearance();
  const dark = preferences.theme === "dark";
  const themeLabel = dark ? "切换至暖白" : "切换至暗夜";
  const accountRow = (
    <SidebarFooterRow
      key="account"
      className={expanded ? "min-w-9 flex-1" : "justify-center"}
    >
      {account}
    </SidebarFooterRow>
  );
  const shortcut = shortcuts?.label("global.settings");
  const isSettingsOpen = useWorkbenchUiValue(
    (state) => state.overlay === "settings",
  );
  return (
    <IconHoverProvider placement="left">
      <nav
        aria-label="工作台导航"
        data-expanded={expanded}
        className={`workspace-rail pointer-events-none relative z-10 col-start-1 min-h-0 min-w-0 overflow-hidden ${
          notices === undefined
            ? "flex flex-col justify-between"
            : "row-span-full -mr-px grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid"
        }`}
      >
        <div
          data-rail-entries=""
          data-testid="activity-rail-entries"
          className="pointer-events-auto ms-1.5 flex min-h-0 w-11 flex-col"
        >
          <div
            className="grid min-h-13 shrink-0 place-items-center"
            data-tauri-drag-region=""
          >
            <BrandMark
              data-testid="workbench-mark"
              variant="rail"
              className="pointer-events-none ui-icon-24"
            />
          </div>
          <div className="flex min-h-0 flex-col items-center gap-0.5 overflow-y-auto px-0.5 py-1.5 [scrollbar-width:none]">
            {entries.map((entry) => (
              <ActivityRailEntry
                key={entry.id}
                entry={entry}
                selected={selected === entry.id}
                expanded={expanded}
              />
            ))}
          </div>
        </div>
        <IconHoverProvider placement={expanded ? "top" : "left"}>
          <div className="pointer-events-auto flex min-w-0 shrink-0 flex-col">
            {notices}
            <div
              className={`flex min-w-0 items-center gap-1 ${sidebarFooterInset} ${expanded ? "pt-2 pr-3 pl-2.5" : "w-14 flex-col"}`}
            >
              {expanded && accountRow}
              {actions}
              {openUsage && (
                <IconButton
                  iconSize="rail"
                  type="button"
                  aria-label="使用统计"
                  aria-haspopup="dialog"
                  data-hint="使用统计"
                  className={iconButton}
                  onClick={openUsage}
                >
                  <CreditIcon usageOnly className="ui-icon-18" />
                </IconButton>
              )}
              {appearance && (
                <IconButton
                  iconSize="rail"
                  type="button"
                  aria-label={themeLabel}
                  data-hint={themeLabel}
                  className={iconButton}
                  onClick={() => appearance.setTheme(dark ? "warm" : "dark")}
                >
                  {dark ? (
                    <SunIcon className="ui-icon-18" />
                  ) : (
                    <MoonIcon className="ui-icon-18" />
                  )}
                </IconButton>
              )}
              <IconButton
                iconSize="rail"
                type="button"
                aria-label="设置"
                aria-haspopup="dialog"
                aria-expanded={isSettingsOpen}
                data-active={isSettingsOpen}
                data-hint={shortcut ? "设置 · " + shortcut : "设置"}
                onContextMenu={(event) => {
                  if (!shortcuts) return;
                  event.preventDefault();
                  event.stopPropagation();
                  shortcuts.open("global.settings");
                }}
                data-testid="task-settings-button"
                className={iconButton}
                onClick={() =>
                  readWorkbenchUi(layout).toggleOverlay("settings")
                }
              >
                <SettingsIcon className="ui-icon-18" />
              </IconButton>
              {!expanded && accountRow}
            </div>
          </div>
        </IconHoverProvider>
      </nav>
    </IconHoverProvider>
  );
}
