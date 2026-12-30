import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { projectConversationPageId, projectOverviewPageId } from "../workspace/pageIds.ts";
import { useEffect, useReducer } from "react";
import type { HeaderBannerProps, ProjectViewProps, WorkbenchContributions } from "../../workbench/types.ts";
import { useSessionValue, useConversation } from "./bindings/conversationView.ts";
import { useProjectName, useWorkspaceCommands, useWorkspaceService, useWorkspaceValue } from "./bindings/workspaceView.ts";
import { useProjectNavigation, useProjectView } from "./bindings/projectView.tsx";
import { SessionReconnect } from "../conversation/ui/ReconnectButton.tsx";
import { pathKey } from "../../../shared/panelPaths.ts";
import {
  formatCopyablePath,
  formatWorkspacePathLabel,
} from "../../../shared/workspaceText.ts";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { useSessionRename } from "./useSessionRename.ts";
import { sessionPinKey } from "../sessions/sessionPin.ts";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { SessionTarget } from "../service.ts";
import { ArrowLeftIcon, CopyIcon, EllipsisIcon, FolderGlyph, MessageCirclePlusIcon, PencilIcon } from "../../../shared/ui/icons.tsx";

const BAR_BUTTON_CLASS =
  "flex shrink-0 items-center justify-center rounded-control text-ink transition-colors hover:bg-hover hover:text-ink";

export function NewSessionHeaderAction({
  project: contextPath,
}: ProjectViewProps) {
  const hintNewSession = hintTooltipProps("新建会话");
  const view = useProjectView();
  const newSession = (): void => {
    if (!view?.isActive()) return;
    if (contextPath !== null) {
      // 有项目上下文：直接在该项目开一条新会话（乐观切会话视图，
      // 连接在后台串行队列建立——与树行【+】同一动作入口）
      void view.project.sessions.startNewSession(contextPath);
      return;
    }
    // 无上下文（空态 / 全屏页）：面板锚在树体顶部，收起态无处可挂——
    // 先还原树列与项目视角，再打开【+】面板
    view.navigation?.expandSidebar();
    view.sidebar.getState().toggleAddPanel();
  };
  return (
    <IconButton
      type="button"
      aria-label="新建会话"
      onClick={newSession}
      {...hintNewSession}
      className={BAR_BUTTON_CLASS}
    >
      <MessageCirclePlusIcon className="ui-icon-16" />
    </IconButton>
  );
}

/** 返回按钮：arrow-left +「返回」，全视图共用（aria-label 与可见文案一致）。 */
function BackButton({
  onClick,
  title,
}: {
  readonly onClick: () => void;
  /** 悬停提示：说明这一下回到哪（可见文案保持统一的「返回」）。 */
  readonly title: string;
}) {
  const hint = hintTooltipProps(title);
  return (
    <ActionButton
      tone="ghost"
      onClick={onClick}
      aria-label="返回"
      className="flex shrink-0 items-center gap-1 px-1.5 py-1 text-xs"
      {...hint}
      leadingIcon={<ArrowLeftIcon className="ui-icon-14" strokeWidth={2} />}
    >
      返回
    </ActionButton>
  );
}

/** Folder 钮（ZCode WorkspaceHeaderSections :508-536 ghost icon-md 同构）：
 *  点击进项目总览——ZCode 点击开上下文 tooltip，desktop 以既有「项目总览」
 *  承接路径信息，完整路径通过公共悬浮提示展示。 */
function FolderButton({ path }: { readonly path: string }) {
  const showOverview = useProjectNavigation()?.showOverview;
  const name = useProjectName(path);
  return (
    <IconButton
      type="button"
      data-testid="workspace-path"
      aria-label={name}
      placement="top"
      data-hint={formatWorkspacePathLabel(path)}
      onClick={() => {
        showOverview?.(path);
      }}
      className={BAR_BUTTON_CLASS}
    >
      <FolderGlyph isExpanded={false} className="ui-icon-16 text-ink-subtle" />
    </IconButton>
  );
}

/** 会话是为哪件事开的（如 Supervisor 的事项）：点一下回到那件事。 */
function OwnerButton({ session }: { readonly session: SessionTarget }) {
  const sessions = useProjectView()?.project.sessions;
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => sessions?.subscribeSessionOwners?.(refresh), [sessions]);
  const owner = sessions?.sessionOwner?.(session);
  if (!owner) return null;
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      onClick={owner.open}
      className="min-w-0 max-w-64 shrink"
      {...hintTooltipProps(owner.hint)}
      leadingIcon={<owner.Icon className="ui-icon-14 shrink-0" />}
    >
      {owner.title}
    </ActionButton>
  );
}

/** 会话视图的标题区（ZCode WorkspaceHeaderSections :413-580 形态）：
 *  Folder 钮 + 会话标题 h1 + Ellipsis 更多菜单。 */
function SessionBar({ project: path }: { readonly project: string }) {
  const activeSessionId = useSessionValue((state) => state.activeSessionId);
  const openingSessionId = useSessionValue((state) => state.openingSessionId);
  const displayedSessionId = openingSessionId ?? activeSessionId;
  const agentKey = useSessionValue((state) => state.agentKey);
  const view = useProjectView();
  const sessionsByPath = useSessionValue((state) => state.sessionsByPath);
  const hintMore = hintTooltipProps("更多");
  const { menu, open, dismiss } = useMenuController();
  const entry = Object.entries(sessionsByPath)
    .filter(([projectPath]) => pathKey(projectPath) === pathKey(path))
    .flatMap(([, sessions]) => sessions)
    .find((session) => session.id === displayedSessionId);
  const origin = entry || !displayedSessionId || !agentKey ? undefined
    : view?.project.sessions.sessionOrigin?.({ workspacePath: path, sessionId: displayedSessionId, agentKey });
  const title = entry?.title ?? origin?.title ?? "会话";
  const rename = useSessionRename(
    sessionPinKey(path, displayedSessionId ?? "", agentKey),
    title,
    (draft) => displayedSessionId !== null && view?.isActive()
      ? view.project.sessions.renameDisplayedSession(path, agentKey, displayedSessionId, draft)
      : undefined,
  );
  // 手动名生效时悬停可见原生名（ACP 提供的自动命名）
  const titleTooltip =
    entry?.nativeTitle !== undefined && entry.nativeTitle !== title
      ? `${entry.nativeTitle}（双击重命名；清空提交恢复自动命名）`
      : "双击重命名；清空提交恢复自动命名";

  function openMoreMenu(trigger: HTMLButtonElement): void {
    open(
      "more",
      "更多",
      [
        // 有来处的会话用来处的标题，不在这里改名。
        ...(origin ? [] : [{
          id: "rename",
          label: "重命名",
          icon: <PencilIcon className="ui-icon-16" />,
          onSelect: rename.start,
        }]),
        {
          id: "copy-path",
          label: "复制路径",
          icon: <CopyIcon className="ui-icon-16" />,
          onSelect: () => {
            void navigator.clipboard
              ?.writeText(formatCopyablePath(path))
              ?.catch(() => undefined);
          },
        },
      ],
      // ZCode WorkspaceHeaderSections.tsx:580 会话更多菜单 align="start"：
      // 菜单左缘对齐触发器左缘（ZCode 菜单容器 w-48）
      { trigger, align: "start" },
    );
  }

  return (
    <>
      {origin && <BackButton onClick={origin.back} title={`返回${origin.source}`} />}
      <FolderButton path={path} />
      {rename.renaming ? (
        <div className="flex min-w-0 flex-col">
        <input
          autoFocus
          value={rename.draft}
          aria-label="会话名称"
          aria-invalid={rename.error ? true : undefined}
          readOnly={rename.saving}
          placeholder="留空提交恢复自动命名"
          onChange={(event) => rename.setDraft(event.target.value)}
          onKeyDown={rename.onKeyDown}
          onBlur={rename.onBlur}
          className={`${fieldSurfaceClass} max-w-[16rem] truncate px-1.5 py-0.5 text-title font-medium`}
        />
        {rename.error && <span role="alert" className="text-xs text-danger-ink">改名未保存，按回车重试。{rename.error}</span>}
        </div>
      ) : (
        <h1
          data-testid="workspace-title"
          data-hint={origin ? title : titleTooltip}
          onDoubleClick={origin ? undefined : rename.start}
          // ZCode WorkspaceHeaderSections.tsx:541-557：h1 本体只挂 min-w-12
          // （截断下限），省略号由内层 <span class="min-w-0 truncate"> 承载
          // ——text-overflow 不作用于 flex 容器，truncate 挂 h1 上不出省略号
          className="flex min-w-12 max-w-100 shrink items-center gap-2 font-semibold text-ink text-ui-base @max-[560px]/workspace-header:max-w-[30vw] @max-[420px]/workspace-header:max-w-[22vw]"
        >
          <span className="min-w-0 truncate">{title}</span>
        </h1>
      )}
      {displayedSessionId && agentKey && (
        <OwnerButton
          session={{
            workspacePath: path,
            sessionId: displayedSessionId,
            agentKey,
          }}
        />
      )}
      {/* Ellipsis 更多菜单（ZCode WorkspaceHeaderSections :566-580 同位） */}
      <IconButton
        type="button"
        data-testid="workspace-more-button"
        aria-label="更多"
        aria-haspopup="menu"
        aria-expanded={menu !== null && menu.id === "more" && !menu.closing}
        {...hintMore}
        onClick={(event) => {
          if (menu !== null && menu.id === "more" && !menu.closing) {
            dismiss();
            return;
          }
          openMoreMenu(event.currentTarget);
        }}
        className={BAR_BUTTON_CLASS}
      >
        <EllipsisIcon className="ui-icon-16" />
      </IconButton>
      <SessionReconnect />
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

/** 项目总览的标题区：返回 + 项目名 + 路径 + 关闭项目（次级）。 */
function OverviewBar({ project: path }: { readonly project: string }) {
  const name = useProjectName(path);
  const navigation = useProjectNavigation();
  const activePath = useWorkspaceValue((state) => state.activePath);
  const foregroundSession = useConversation()?.session;
  const isConnecting = useSessionValue((state) => state.isConnecting);
  const workspace = useWorkspaceService();
  const closeWorkspace = useWorkspaceCommands()?.closeWorkspace;
  const isConnectingThis = isConnecting && activePath === path;

  // 返回落点：该项目有活跃会话则回会话视图，否则清空上下文回落空态
  const back = (): void => {
    const hasActiveSession =
      foregroundSession?.getState().activeSessionId != null &&
      workspace?.getState().activePath === path;
    if (hasActiveSession) {
      navigation?.showConversation(path);
    } else {
      navigation?.clearContext(path);
    }
  };

  return (
    <>
      <BackButton
        onClick={back}
        title="返回（该项目有会话则回会话，否则回空态）"
      />
      <h2 className="min-w-0 truncate text-ui-base font-semibold text-ink">
        {name}
      </h2>
      <span
        className="min-w-0 truncate font-mono text-xs text-ink-faint"
        data-hint={formatWorkspacePathLabel(path)}
      >
        {formatWorkspacePathLabel(path)}
      </span>
      {/* 仅在项目已打开（或连接中）时提供关闭；连接中禁闭防误触 */}
      {activePath === path && (
        <ActionButton
          tone="secondary"
          type="button"
          onClick={closeWorkspace}
          disabled={isConnectingThis}
          className="ml-1 shrink-0 px-3 py-1 text-xs"
        >
          关闭项目
        </ActionButton>
      )}
    </>
  );
}

/** 仅在当前项目可见时投递，离开或恢复后撤下。 */
function ConnectErrorBanner({ project: path, feedback }: HeaderBannerProps) {
  const error = useWorkspaceValue((state) => state.lastConnectError);
  const localFailure = useSessionValue(state =>
    (state.isDraftPreparing && !!state.lastError) || !!state.connectionFailure || !!state.agentCrashed);
  const activePath = useWorkspaceValue(state => state.activePath);
  const dismissConnectError = useWorkspaceCommands()?.dismissConnectError;
  const openSettings = useProjectNavigation()?.openSettings;
  useEffect(() => {
    if (!feedback || error?.path !== path || (activePath === path && localFailure)) return;
    const key = "agent-connect:" + path;
    const timeout = /timeout|timed out|超时/i.test(error.message);
    const clear = () => dismissConnectError?.(path);
    feedback.showToast({
      dedupeKey: key,
      variant: "danger",
      message: timeout ? "Agent 连接超时" : "Agent 连接失败",
      summary: timeout ? "请检查网络和代理设置后重试。" : /ENOENT|不存在|找不到|可执行文件路径/.test(error.message) ? "请检查设置中的 Agent 可执行路径。" : "请检查 Agent 设置，或展开详情查看原因。",
      details: error.message,
      dismissLabel: "关闭错误提示",
      onDismiss: clear,
      action: {label: "打开设置", run: () => {clear(); openSettings?.();}},
    });
    const item = feedback.toasts.getState().items.find(i => i.dedupeKey === key);
    return () => {if (item) feedback.dismissToast(item.id);};
  }, [error, path, feedback, dismissConnectError, openSettings, localFailure, activePath]);
  return null;
}

export const projectHeaders: readonly WorkbenchContributions["headers"][] = [
  { id: projectConversationPageId, View: SessionBar, Banner: ConnectErrorBanner },
  { id: projectOverviewPageId, View: OverviewBar, Banner: ConnectErrorBanner },
];
