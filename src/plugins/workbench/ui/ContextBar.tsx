import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { keyboardFocusClass } from "../../../shared/ui/controls.tsx";
import { useWorkbenchUiValue, useRightPanelValue, readRightPanel, useWorkbenchLayout } from "./bindings/layoutView.ts";
import { emptyPanel } from "../layout/rightPanelStore.ts";
import { useContext, type Ref } from "react";
import { useWorkbenchEntries, WorkbenchContext } from "./bindings/react.ts";
import { useWorkbenchBasePage } from "./bindings/pages.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { CircleHelpIcon, PanelRightCloseIcon, PanelRightOpenIcon } from "../../../shared/ui/icons.tsx";
import type { WorkAreaFrame, WorkbenchLauncher, WorkbenchSnapshot } from "../types.ts";
import { SidebarToggle } from "./SidebarToggle.tsx";
import { HeaderIndicators } from "./HeaderIndicators.tsx";
import { WindowControls } from "./WindowControls.tsx";

const BAR_BUTTON_CLASS =
  `flex shrink-0 items-center justify-center rounded-control text-ink transition-colors hover:bg-hover hover:text-ink ${keyboardFocusClass}`;

function HelpMenuButton() {
  const items = useWorkbenchEntries("helpItems");
  return items.length ? <HelpMenu items={items} /> : null;
}

function HelpMenu({ items }: { readonly items: WorkbenchSnapshot["helpItems"] }) {
  const workbench = useContext(WorkbenchContext);
  const hint = hintTooltipProps("帮助");
  const { menu, open, dismiss } = useMenuController();
  // closing 态（退场动画中）视作已关：aria-expanded 翻 false，触发器
  // 再点即重开（open 已清挂起的退场计时器）
  const isOpen = menu !== null && menu.id === "help" && !menu.closing;
  const entries = items.map((item) => ({
    id: item.id,
    label: item.label,
    icon: <item.Icon className="ui-icon-16" />,
    onSelect: () => {
      if (workbench?.getSnapshot().helpItems.includes(item)) item.run();
    },
  }));
  return (
    <>
      <IconButton
        type="button"
        data-testid="help-menu-button"
        aria-label="帮助"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        {...hint}
        onClick={(event) => {
          if (isOpen) {
            dismiss();
            return;
          }
          open("help", "帮助菜单", entries, { trigger: event.currentTarget });
        }}
        className={BAR_BUTTON_CLASS}
      >
        <CircleHelpIcon className="ui-icon-16" />
      </IconButton>
      {menu !== null && (
        <ContextMenu
          entries={entries}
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

function DockToggle({ id, launcher }: { id: string; launcher: WorkbenchLauncher }) {
  const { label, Icon } = launcher;
  const hint = hintTooltipProps(label);
  const open = useWorkbenchUiValue((state) => state.openDock === id);
  const toggle = useWorkbenchUiValue((state) => state.toggleDock);
  return (
    <IconButton
      type="button"
      data-testid={`${id}-toggle`}
      data-dock-toggle={id}
      aria-label={label}
      aria-pressed={open}
      onClick={() => toggle(id)}
      {...hint}
      className={`${BAR_BUTTON_CLASS}${open ? " bg-selected" : ""}`}
    >
      <Icon className="ui-icon-16" />
    </IconButton>
  );
}

/** 开合右栏时保留同一按钮的焦点和位置。 */
function SidePaneToggle({ project }: { readonly project: string }) {
  const workbenchLayout = useWorkbenchLayout();
  const hint = hintTooltipProps("展开侧工具栏 / 收起侧工具栏");
  const panel = useRightPanelValue(
    (state) => state.projects[pathKey(project)] ?? emptyPanel,
  );
  const Icon = panel.open ? PanelRightCloseIcon : PanelRightOpenIcon;
  const toggle = (): void => {
    const store = readRightPanel(workbenchLayout);
    const current = store.projects[pathKey(project)] ?? emptyPanel;
    if (current.open) {
      store.collapse(project);
    } else {
      // 重开右栏：active/tabs 原样保留（新标签模型下 active 越界时由
      // restorePanels 迁移与起始页回落兜底）
      store.open(project);
    }
  };
  return (
    <IconButton
      type="button"
      data-testid="side-pane-toggle"
      aria-label="展开/收起侧工具栏"
      aria-pressed={panel.open}
      onClick={toggle}
      {...hint}
      className={BAR_BUTTON_CLASS}
    >
      <Icon className="ui-icon-16" />
    </IconButton>
  );
}

/**
 * 顶栏本体：全应用唯一顶栏。左侧是随视图切换的标题区（返回 / 标题 /
 * Folder / 更多菜单），右侧是帮助、底部面板、分栏和窗控。
 * 空态（未选中项目的总览）左段留空。
 */
export function ContextBar({
  frame,
  titleRef,
}: {
  /** 占满中间的页面用了共用外框：标题由它写，工具按钮照常。 */
  readonly frame?: WorkAreaFrame;
  readonly titleRef?: Ref<HTMLDivElement>;
} = {}) {
  const feedback = useContext(WorkbenchContext);
  const basePage = useWorkbenchBasePage();
  const overlay = useWorkbenchUiValue((state) => state.overlay === "settings" ? null : state.overlay);
  const sidebarCollapsed = useWorkbenchUiValue(
    (state) => state.sidebarCollapsed,
  );
  const contextPath = useWorkbenchUiValue((state) => state.contextPath);
  const sidebarId = useWorkbenchUiValue((state) => state.sidebarId);
  const sidebarPage = useWorkbenchEntries("sidebar").find((entry) => entry.id === sidebarId && entry.WorkArea);
  const hasTools = overlay === null && (!sidebarPage || frame !== undefined);
  const header = useWorkbenchEntries("headers").find(({ id }) => id === basePage?.id);
  const collapsedActions = useWorkbenchEntries("collapsedHeaderActions");
  const rightIndicators = useWorkbenchEntries("rightHeaderIndicators");
  const docks = useWorkbenchEntries("docks");
  const Title = header?.View;
  const Banner = header?.Banner;

  return (
    <header
      data-testid="workspace-header"
      aria-label="上下文条"
      className="workspace-header @container/workspace-header relative flex w-full shrink-0 bg-base border-b border-border/50"
    >
      <div
        className="flex h-12 min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden p-2"
        data-tauri-drag-region=""
      >
        {overlay !== null ? (
          <div />
        ) : (
          <div className={`flex min-w-0 items-center gap-2 overflow-hidden ${frame ? "flex-1" : ""}`}>
            {sidebarCollapsed && (
              <>
                <SidebarToggle collapsed={true} />
                {!sidebarPage && collapsedActions.map(({ id, View }) => (
                  <View key={id} project={contextPath} />
                ))}
                <HeaderIndicators compact />
              </>
            )}
            {frame ? (
              <div
                ref={titleRef}
                data-tauri-drag-region=""
                className="flex h-full min-w-0 flex-1 items-center gap-2"
              />
            ) : sidebarPage
              ? <span className="truncate text-ui-base font-semibold">{sidebarPage.label}</span>
              : Title && contextPath !== null && <Title project={contextPath} />}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <div className="workspace-tools contents">
            {rightIndicators.map(({ id, View }) => (
              <View key={id} />
            ))}
            <HelpMenuButton />
            {hasTools && docks.map(({ id, launcher }) =>
              launcher && <DockToggle key={id} id={id} launcher={launcher} />,
            )}
            {hasTools && contextPath !== null && (
              <SidePaneToggle project={contextPath} />
            )}
          </div>
          <WindowControls />
        </div>
      </div>
      {overlay === null && !sidebarPage && Banner && contextPath !== null && (
        <Banner project={contextPath} feedback={feedback ?? undefined} />
      )}
    </header>
  );
}

export default ContextBar;
