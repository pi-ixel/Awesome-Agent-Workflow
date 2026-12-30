import { useSlidingSelection } from "../../../shared/ui/controls/useSlidingSelection.ts";
import { createPortal } from "react-dom";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  SessionForkDialog,
  sessionForkLabel,
  type SessionForkSelection,
} from "./SessionForkDialog.tsx";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TreeBranch, treeChevronClass } from "../../../shared/ui/TreeMotion.tsx";
import { useSessionValue } from "./bindings/conversationView.ts";
import { useProjectName, useWorkspaceCommands, useWorkspaceValue } from "./bindings/workspaceView.ts";
import { useProject, useProjectNavigation, useProjectPageValue, useProjectSidebarValue, useProjectExtension } from "./bindings/projectView.tsx";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { parseSessionPinKey, sessionPinKey } from "../sessions/sessionPin.ts";
import { sessionArchiveKey } from "../sessions/sessionArchiveStore.ts";
import { emptyCatalog } from "../sessions/catalog.ts";
import { isRemoteProjectPath, pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import { getFileManagerOpenLabel } from "../../../shared/fileManager.ts";
import { sessionActivityKey } from "../sessions/sessionActivityStore.ts";
import type { SessionActivityState, SessionCatalogState } from "../sessions/indexTypes.ts";
/**
 * 项目视角在同一分组中展示置顶会话和置顶项目，普通项目在下方。
 * 会话视角展示按更新时间排序的跨项目列表。两种视角复用会话操作和行尾状态。
 * 只有当前内容对应的项目或会话高亮，切换会话时优先标记正在打开的目标。
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { SESSION_LIST_PAGE_SIZE } from "./sidebarState.ts";
import { StatusDot, keyboardFocusClass, rowSelectedClass } from "../../../shared/ui/controls.tsx";
import { SessionRunningIndicator } from "./SessionRunningIndicator.tsx";
import { SessionChildren } from "./SessionChildren.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { ProjectRenameDialog } from "./ProjectRenameDialog.tsx";
import {
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  CornerDownRightIcon,
  ForkArrowIcon,
  FolderGlyph,
  ProjectGlyph,
  ListFilterIcon,
  PlusIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
  EllipsisIcon,
  MessageCircleIcon,
  TriangleAlertIcon,
  SquareIcon,
  SettingsIcon,
  PencilIcon,
  ArchiveIcon,
  FileTreeIcon,
  WorkflowIcon,
  StarFilledIcon,
  StarOutlineIcon,
} from "../../../shared/ui/icons.tsx";
import {
  basenameOf,
  formatCopyablePath,
  formatWorkspacePathLabel,
} from "../../../shared/workspaceText.ts";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import type { SessionSummary } from "../conversation/sessionStore.ts";
import AddProjectPanel from "./AddProjectPanel.tsx";
import { NewTaskButtonGroup } from "./NewTaskButtonGroup.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import { RemoveProjectDialog } from "./workspaces/RemoveProjectDialog.tsx";
import { flattenRecentSessions } from "../sessions/sessionEntry.ts";
import { createContext, useContext } from "react";
import type { ProjectService } from "../service.ts";
import type { SessionGroup, SessionGroupMember } from "../sessions/sessionGroups.ts";
import { arrangeSessionChildren, prioritizeStarredSessions, type SessionChildItem } from "./sessionGroupLayout.ts";
import { useSessionRename } from "./useSessionRename.ts";
import {
  ArchiveMotionContext,
  useArchiveMotion,
  useArchiveMotionForRow,
  useSessionArchiveMotion,
} from "./sessionArchiveMotion.ts";

const emptyActivity: SessionActivityState = { entries: {}, unreadReplies: {} };
const emptyArchiveKeys: ReadonlySet<string> = new Set<string>();

function useProjectCatalog<T>(select: (state: SessionCatalogState) => T) {
  const project = useProject();
  return useRegisteredSnapshot(project?.sessions.catalog, (state) => select(state ?? emptyCatalog));
}

function useProjectActivity<T>(select: (state: SessionActivityState) => T) {
  const project = useProject();
  return useRegisteredSnapshot(project?.sessions.activity, (state) => select(state ?? emptyActivity));
}

function useArchiveFilter(retainExiting = false) {
  const project = useProject();
  const agentKey = useProjectCatalog((state) => state.agentKey);
  const archived = useRegisteredSnapshot(project?.sessions.archive, (state) => state?.archivedSessions ?? emptyArchiveKeys);
  const motion = useContext(ArchiveMotionContext);
  const exiting = retainExiting && motion?.direction === "archive" ? motion.key : null;
  return (path: string, sessionId: string) => {
    if (archived.size === 0) return false;
    const key = sessionArchiveKey(path, sessionId, agentKey);
    return key !== exiting && archived.has(key);
  };
}

/** 项目视角里，置顶会话只在置顶分组出现，计数和折叠状态也遵循同一规则。 */
function useProjectSessionFilter(path: string, retainExiting = false) {
  const isArchived = useArchiveFilter(retainExiting);
  const owner = useCatalogOwner();
  const pinned = useWorkspaceValue((state) => state.pinnedSessions);
  const keys = useMemo(() => new Set(pinned), [pinned]);
  return (id: string) => isArchived(path, id) || (keys.size > 0 && keys.has(sessionPinKey(path, id, owner)));
}

const emptyGroups: readonly SessionGroup[] = [];

function useSessionGroups(path: string): readonly SessionGroup[] {
  const project = useProject();
  return useRegisteredSnapshot(project?.sessions.groups, (state) => state?.byPath[pathKey(path)] ?? emptyGroups);
}

/** 会话所属的分组与成员信息（置顶、最近会话共用）。 */
function findSessionGroupMembership(groups: readonly SessionGroup[], sessionId: string) {
  for (const group of groups) {
    const member = group.members.find((item) => item.sessionId === sessionId);
    if (member) return { group, member };
  }
  return undefined;
}

function useCatalogOwner() {
  return useProjectCatalog((state) => state.agentKey ?? undefined);
}

/** The catalog remains selected-Agent scoped when the content view switches sessions. */
function useSessionLists() {
  return useProjectCatalog((state) => state.sessionsByPath);
}

/** 侧栏单例菜单的宿主接口：行组件经它开菜单，状态收在树根（ZCode 列表级
 *  单例 TaskList.tsx:121-128 的同位——同一时刻只有一个菜单）。 */
interface SidebarMenuApi {
  /** 指针右键：clientX/Y 即锚点（菜单左上角候选位，碰撞避让后定稿）。 */
  openAtPointer: (
    x: number,
    y: number,
    label: string,
    entries: readonly ContextMenuEntry[],
  ) => void;
  /** 键盘 ContextMenu/Shift+F10：行矩形右缘为锚点（ beside 行弹出）。 */
  openAtRect: (
    rect: DOMRect,
    label: string,
    entries: readonly ContextMenuEntry[],
  ) => void;
  dismiss: () => void;
}

/** 把项目树的行菜单适配到统一的菜单控制器。 */
function useSidebarMenuController() {
  const { menu, open, dismiss } = useMenuController();

  const api = useMemo<SidebarMenuApi>(
    () => ({
      openAtPointer: (x, y, label, entries) => {
        open(`row:${label}`, label, entries, { x, y, side: "bottom" });
      },
      openAtRect: (rect, label, entries) => {
        open(`row:${label}`, label, entries, {
          x: rect.right,
          y: rect.bottom + 4,
          side: "bottom",
        });
      },
      dismiss,
    }),
    [open, dismiss],
  );

  return { menu, api, open };
}

/** 键盘合成右键（ContextMenu 键 / Shift+F10，ZCode 行键控同款）。 */
function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

const projectRowActionClass =
  "rounded-control text-ink-soft transition-colors hover:bg-surface-hover hover:text-ink " +
  keyboardFocusClass;
const sessionRowActionReveal =
  "opacity-0 group-hover/session-row:opacity-100 group-has-[:focus-visible]/session-row:opacity-100 [@media(hover:none)]:opacity-100";
const sessionRowActionClass = `shrink-0 rounded-control transition-opacity hover:bg-surface-hover ${sessionRowActionReveal} ${keyboardFocusClass}`;
const sessionRowFrameClass =
  "group/session-row relative flex min-w-0 items-center gap-1 rounded-control pr-1";
// 状态点与悬浮显示的归档图标共用同一条中线。
const sessionRowStatusClass =
  "flex min-w-0 shrink-0 items-center justify-end gap-2 empty:hidden has-[>[role=img]]:w-6 has-[>[role=img]]:justify-center";
const sessionRowStatusReveal =
  "group-hover/session-row:hidden [@media(hover:hover)]:group-has-[:focus-visible]/session-row:hidden";
const sessionRowActionsClass = "flex shrink-0 items-center gap-1";
// 鼠标移出时操作离开布局，但仍可由 Tab 聚焦并原位显示。
const sessionRowActionsReveal =
  "pointer-events-none absolute right-1 group-hover/session-row:pointer-events-auto group-hover/session-row:static group-has-[:focus-visible]/session-row:pointer-events-auto group-has-[:focus-visible]/session-row:static [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static";

/** 项目名切换展开，行尾按钮与菜单提供独立操作。 */
const ProjectNodeRow = memo(function ProjectNodeRow({
  path,
  isPinned,
  isExpanded,
  isSelected,
  sessions,
  menu,
}: {
  readonly path: string;
  readonly isPinned: boolean;
  readonly isExpanded: boolean;
  readonly isSelected: boolean;
  readonly sessions: readonly SessionSummary[] | undefined;
  readonly menu: SidebarMenuApi;
}) {
  const projectService = useProject();
  const navigation = useProjectNavigation();
  // 扩展经 zustand store 发布（不是 ReadonlySnapshot），渲染时现取。
  const treeAction = useProjectExtension()?.getState().view?.treeAction;
  const editDisabled = useWorkspaceValue((state) => state.projectEditDisabled === true);
  const togglePinned = projectService?.projects.togglePinned;
  const toggleExpanded = useProjectSidebarValue((state) => state.toggleExpanded);
  const config = useWorkspaceValue((state) => state.projectFolders?.[pathKey(path)]);
  const name = useProjectName(path);
  const sessionCount = sessions?.length ?? 0;
  const row = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<number>(0);
  const [card, setCard] = useState<{ left: number; top: number }>();
  const [dialog, setDialog] = useState<"edit" | "rename">();
  const editForm = dialog === "edit"
    ? navigation?.renderEditProjectForm?.(path, () => setDialog(undefined))
    : null;

  const closeCard = useCallback(() => {
    window.clearTimeout(hoverTimer.current);
    setCard(undefined);
  }, []);
  useEffect(() => {
    if (!card) return;
    window.addEventListener("resize", closeCard);
    return () => window.removeEventListener("resize", closeCard);
  }, [card, closeCard]);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  function beginHover() {
    window.clearTimeout(hoverTimer.current);
    if (card || dialog) return;
    hoverTimer.current = window.setTimeout(() => {
      const rect = row.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(340, window.innerWidth - 32);
      const height = Math.min(
        278,
        122 + (1 + (config?.relatedPaths.length ?? 0)) * 26,
      );
      setCard({
        left: Math.max(
          16,
          Math.min(rect.right + 6, window.innerWidth - width - 16),
        ),
        top: Math.max(16, Math.min(rect.top, window.innerHeight - height - 16)),
      });
    }, 260);
  }

  function endHover() {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(closeCard, 180);
  }

  function editProject() {
    if (editDisabled) return;
    closeCard();
    setDialog("edit");
  }
  const hintNewSession = hintTooltipProps("新建会话");
  const hintFiles = hintTooltipProps("浏览项目文件");
  const hintMoreActions = hintTooltipProps("更多操作");
  const feedback = useFeedback();
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [removing, setRemoving] = useState(false);

  async function removeProject() {
    if (!navigation || removing) return;
    setConfirmRemoval(false);
    setRemoving(true);
    try {
      await navigation.removeProject(path);
    } catch (error) {
      feedback?.({ variant: "danger", message: `移除项目失败：${String(error)}` });
    } finally {
      setRemoving(false);
    }
  }

  async function copyProjectPath() {
    try {
      await navigator.clipboard.writeText(formatCopyablePath(path));
      feedback?.({ variant: "ok", message: "已复制" });
    } catch {
      feedback?.({ variant: "danger", message: "复制路径失败" });
    }
  }

  function buildEntries(): ContextMenuEntry[] {
    const directories = new Map<string, string>();
    for (const folder of [path, ...(config?.relatedPaths ?? [])]) {
      const actual = projectFolderPath(folder);
      if (!directories.has(pathKey(actual))) directories.set(pathKey(actual), actual);
    }
    const folders = [...directories.values()];
    const openFolder = async (folder: string) => {
      try {
        await navigation?.openInFileManager(folder);
      } catch (error) {
        feedback?.({
          variant: "danger",
          message: `打开目录失败：${String(error)}`,
        });
      }
    };
    const openEntry = {
      id: "open-in-file-manager",
      label: getFileManagerOpenLabel(),
      icon: <FolderGlyph className="ui-icon-16" />,
      disabled: !navigation,
    };
    return [
      {
        id: "new-session",
        label: "新建会话",
        icon: <PlusIcon className="ui-icon-16" />,
        onSelect: () => {
          void projectService?.sessions.startNewSession(path);
        },
      },
      ...(treeAction ? [{
        id: "project-extension",
        label: treeAction.label,
        icon: <treeAction.Icon className="ui-icon-16" />,
        onSelect: () => {
          navigation?.selectOverview(path);
          treeAction.run(path);
        },
      }] : []),
      {
        id: "edit-project",
        label: "编辑项目",
        icon: <SettingsIcon className="ui-icon-16" />,
        disabled: editDisabled || !navigation?.renderEditProjectForm,
        onSelect: editProject,
      },
      {
        id: "rename-project",
        label: "重命名项目",
        icon: <PencilIcon className="ui-icon-16" />,
        disabled: !projectService,
        onSelect: () => {
          closeCard();
          setDialog("rename");
        },
      },
      ...(!isRemoteProjectPath(path)
        ? [
            folders.length === 1
              ? {
                  ...openEntry,
                  onSelect: () => {
                    void openFolder(folders[0]!);
                  },
                }
              : {
                  ...openEntry,
                  children: folders.map((folder) => ({
                    id: folder,
                    label: basenameOf(folder),
                    description: folder,
                    icon: <FolderGlyph className="ui-icon-16" />,
                    onSelect: () => {
                      void openFolder(folder);
                    },
                  })),
                },
          ]
        : []),
      {
        id: "copy-path",
        label: "复制路径",
        icon: <CopyIcon className="ui-icon-16" />,
        onSelect: () => void copyProjectPath(),
      },
      { type: "separator" },
      {
        id: "pin",
        label: isPinned ? "取消置顶" : "置顶",
        icon: isPinned ? (
          <PinOffIcon className="ui-icon-16" />
        ) : (
          <PinIcon className="ui-icon-16" />
        ),
        onSelect: () => {
          togglePinned?.(path);
        },
      },
      {
        id: "remove",
        label: "从列表移除",
        icon: <XIcon className="ui-icon-16" />,
        disabled: !navigation || removing,
        onSelect: () => setConfirmRemoval(true),
      },
    ];
  }

  return (
    <div
      ref={row}
      onPointerLeave={endHover}
      onContextMenu={(event) => {
        if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;
        event.preventDefault();
        closeCard();
        menu.openAtPointer(
          event.clientX,
          event.clientY,
          "项目菜单",
          buildEntries(),
        );
      }}
      onKeyDown={(event) => {
        if (
          isContextMenuKey(event) &&
          event.target instanceof Node &&
          event.currentTarget.contains(event.target)
        ) {
          event.preventDefault();
          closeCard();
          menu.openAtRect(
            event.currentTarget.getBoundingClientRect(),
            "项目菜单",
            buildEntries(),
          );
        }
      }}
      className={`group group/project-row flex min-h-9 min-w-0 items-center gap-1 rounded-control pr-1 transition-colors ${
        isSelected ? rowSelectedClass : "hover:bg-hover"
      }`}
    >
      {/* 点击项目行展开或收起，悬停显示完整路径。 */}
      <NavigationRow
        layout="compound"
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") beginHover();
        }}
        onClick={() => {
          closeCard();
          toggleExpanded(path, isExpanded);
        }}
        aria-expanded={isExpanded}
        aria-current={isSelected ? "true" : undefined}
        data-hint={formatWorkspacePathLabel(path)}
        data-hint-focus-only=""
        className="min-h-9 items-center gap-2.5 pl-2.5 pr-1"
      >
        <span aria-hidden="true" className="group/glyph relative flex ui-icon-16 shrink-0 items-center justify-center">
          <span className="group-hover/glyph:invisible">
            <ProjectGlyph
              remote={isRemoteProjectPath(path)}
              multiple={(config?.relatedPaths.length ?? 0) > 0}
              expanded={isExpanded}
            />
          </span>
          <ChevronRightIcon className={`invisible absolute ui-icon-14 text-ink-subtle group-hover/glyph:visible ${treeChevronClass} ${isExpanded ? "rotate-90" : ""}`} />
        </span>
        <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-ink">
          {name}
        </span>
      </NavigationRow>
      {!isExpanded && (
        <CollapsedProjectActivity path={path} sessions={sessions} />
      )}
      {/* 收起后保留按钮的聚焦能力，菜单关闭时可以归还焦点并露出操作。 */}
      <div className="flex max-w-0 shrink-0 items-center overflow-hidden group-hover/project-row:max-w-none group-hover/project-row:overflow-visible group-has-[:focus-visible]/project-row:max-w-none group-has-[:focus-visible]/project-row:overflow-visible [@media(hover:none)]:max-w-none [@media(hover:none)]:overflow-visible">
        <IconButton iconSize="compact"
          type="button"
          aria-label="浏览项目文件"
          {...hintFiles}
          onClick={(event) => {
            event.stopPropagation();
            navigation?.openFiles(path);
          }}
          className={projectRowActionClass}
        >
          <FileTreeIcon className="ui-icon-14" />
        </IconButton>
        <IconButton iconSize="compact"
          type="button"
          aria-label="新建会话"
          {...hintNewSession}
          onClick={(event) => {
            event.stopPropagation();
            void projectService?.sessions.startNewSession(path);
          }}
          className={projectRowActionClass}
        >
          <PlusIcon className="ui-icon-14" />
        </IconButton>
        <IconButton iconSize="compact"
          type="button"
          aria-label="更多操作"
          {...hintMoreActions}
          onClick={(event) => {
            event.stopPropagation();
            closeCard();
            menu.openAtRect(
              event.currentTarget.getBoundingClientRect(),
              "项目菜单",
              buildEntries(),
            );
          }}
          className={projectRowActionClass}
        >
          <EllipsisIcon className="ui-icon-14" />
        </IconButton>
      </div>
      {typeof document !== "undefined" &&
        createPortal(
          <HintSurface
            open={Boolean(card) && !dialog}
            role="group"
            aria-label="项目详情"
            unfoldFrom="left"
            className="fixed z-40 max-h-[calc(100dvh-32px)] w-[min(340px,calc(100vw-32px))] overflow-auto border border-line p-2"
            style={card}
            onPointerEnter={() => window.clearTimeout(hoverTimer.current)}
            onPointerLeave={endHover}
            onFocus={() => window.clearTimeout(hoverTimer.current)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                endHover();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                closeCard();
                row.current?.querySelector("button")?.focus();
              }
            }}
          >
            <div className="space-y-1.5 px-2 py-1.5">
              <div className="flex items-center gap-2 text-ui-base font-semibold text-ink">
                <FolderGlyph className="ui-icon-16 shrink-0 text-ink-mute" />
                <span className="min-w-0 break-all">{name}</span>
              </div>
              <div className="flex items-center gap-2 text-ui-sm text-ink-mute">
                <MessageCircleIcon className="ui-icon-14" />
                {sessionCount} 次会话
              </div>
            </div>
            <ul className="max-h-36 space-y-1.5 overflow-auto border-y border-line px-2 py-2 text-ui-sm text-ink-subtle">
              {[path, ...(config?.relatedPaths ?? [])].map((folder) => (
                <li className="flex items-start gap-2" key={pathKey(folder)}>
                  <FolderGlyph className="mt-0.5 ui-icon-14 shrink-0 text-ink-mute" />
                  <span className="min-w-0 break-all">
                    {formatWorkspacePathLabel(folder)}
                  </span>
                </li>
              ))}
            </ul>
            {navigation?.renderEditProjectForm && (
              <NavigationRow className="mt-1 gap-2" disabled={editDisabled} onClick={editProject}>
                <SettingsIcon className="ui-icon-14 text-ink-mute" />
                编辑项目
              </NavigationRow>
            )}
          </HintSurface>,
          document.body,
        )}
      {editForm}
      {dialog === "rename" && projectService && (
        <ProjectRenameDialog
          name={name}
          defaultName={basenameOf(path)}
          onSave={(value) => projectService.projects.renameProject(path, value)}
          onClose={() => setDialog(undefined)}
        />
      )}
      {confirmRemoval && (
        <RemoveProjectDialog
          path={path}
          onCancel={() => setConfirmRemoval(false)}
          onConfirm={() => void removeProject()}
        />
      )}
    </div>
  );
});

/** 只订阅本行或本组命中的 ID。打开期间以点击目标为准，失败时自然退回原会话。 */
function useSelectedSession(path: string, matches: (id: string) => boolean) {
  const owner = useCatalogOwner();
  const here = useProjectPageValue(
    (state) => state.conversationPage && pathKey(state.contextPath ?? "") === pathKey(path),
  );
  return useSessionValue((state) => {
    const id = state.openingSessionId ?? state.activeSessionId;
    return here && owner === state.agentKey && id && matches(id) ? id : "";
  });
}

function SessionActivityBadge({
  activity,
}: {
  readonly activity: SessionActivityState["entries"][string] | undefined;
}) {
  switch (activity?.status) {
    case "running":
      return <SessionRunningIndicator />;
    case "failed":
      return <StatusDot tone="danger" label="失败" hint="失败" className="ui-icon-7" />;
    case "completed":
      return activity.unread ? <StatusDot tone="info" label="已完成，未查看" hint="已完成，未查看" className="ui-icon-7" /> : null;
    case "waiting":
    case "cancelled": {
      const isWaiting = activity.status === "waiting";
      const label = isWaiting ? "待处理" : "已停止";
      return (
        <span role="img" aria-label={label} {...hintTooltipProps(label)}>
          {isWaiting
            ? <TriangleAlertIcon className="ui-icon-14 text-warn" />
            : <SquareIcon className="ui-icon-12 text-ink-mute" />}
        </span>
      );
    }
    default:
      return null;
  }
}

function CollapsedProjectActivity({
  path,
  sessions,
}: {
  readonly path: string;
  readonly sessions: readonly SessionSummary[] | undefined;
}) {
  const agentKey = useCatalogOwner();
  const exclude = useProjectSessionFilter(path);
  const groups = useSessionGroups(path);
  const sessionIds = arrangeSessionChildren(sessions ?? [], groups, exclude).flatMap((item) =>
    item.kind === "session"
      ? [item.session.id]
      : item.members.map(({ session }) => session.id),
  );
  const activity = useProjectActivity(({ entries }) => {
    let result: SessionActivityState["entries"][string] | undefined;
    for (const id of sessionIds) {
      const entry = entries[sessionActivityKey(path, id, agentKey)];
      if (entry?.status === "waiting") return entry;
      if (entry?.status === "failed") result = entry;
      if (entry?.status === "completed" && entry.unread && result?.status !== "failed") result = entry;
      if (entry?.status === "running") result ??= entry;
    }
    return result;
  });
  if (!activity) return null;
  return (
    <span className="-mr-1 flex w-6 shrink-0 items-center justify-center group-hover/project-row:hidden group-has-[:focus-visible]/project-row:hidden">
      <SessionActivityBadge activity={activity} />
    </span>
  );
}

function useSessionPin(path: string, sessionId: string) {
  const agentKey = useCatalogOwner();
  const toggleSessionPinned = useWorkspaceCommands()?.toggleSessionPinned;
  const revealProject = useProjectSidebarValue((state) => state.revealProject);
  const pinned = useWorkspaceValue((state) =>
    state.pinnedSessions.includes(sessionPinKey(path, sessionId, agentKey)),
  );
  return {
    pinned,
    toggle: () => {
      toggleSessionPinned?.(path, sessionId, agentKey);
      if (pinned) revealProject(path);
    },
  };
}

function useSessionStar(path: string, sessionId: string) {
  const agentKey = useCatalogOwner();
  const toggleStar = useWorkspaceCommands()?.toggleSessionStarred;
  const starred = useWorkspaceValue((state) =>
    state.starredSessions.includes(sessionPinKey(path, sessionId, agentKey)),
  );
  return { starred, toggle: () => toggleStar?.(path, sessionId, agentKey) };
}

function SessionStarAction({ star }: { readonly star: ReturnType<typeof useSessionStar> }) {
  const label = star.starred ? "取消星标会话" : "星标会话";
  const Star = star.starred ? StarFilledIcon : StarOutlineIcon;
  return (
    <IconButton
      iconSize="compact"
      type="button"
      aria-label={label}
      aria-pressed={star.starred}
      {...hintTooltipProps(label)}
      className={`${sessionRowActionClass} ${star.starred ? "text-session-star" : "text-ink-soft hover:text-ink"}`}
      onClick={(event) => {
        event.stopPropagation();
        star.toggle();
      }}
    >
      <Star className="ui-icon-16" />
    </IconButton>
  );
}

/** 置顶和星标与行尾复用操作。运行中会话不能归档。 */
function buildSessionMenuEntries(
  projectService: ProjectService | undefined,
  busySessionIds: ProjectService["sessions"]["busySessionIds"],
  path: string,
  session: SessionSummary,
  onRename: (() => void) | undefined,
  onArchive: () => void,
  star: ReturnType<typeof useSessionStar>,
  pin: ReturnType<typeof useSessionPin>,
  onFork?: () => void,
  onOpen?: () => void,
): ContextMenuEntry[] {
  const liveRuntime = busySessionIds(
    projectService?.sessions.catalog.getState().agentKey ?? undefined,
    path,
  ).has(session.id);
  return [
    {
      id: "open",
      label: "打开会话",
      icon: <CornerDownRightIcon className="ui-icon-16" />,
      onSelect: () => {
        if (onOpen) onOpen();
        else void projectService?.sessions.openSessionFromEntry(path, session.id);
      },
    },
    ...(onFork
      ? [
          {
            id: "fork",
            label: liveRuntime
              ? "分支到新聊天（会话运行中）"
              : sessionForkLabel,
            icon: <ForkArrowIcon className="ui-icon-16" />,
            disabled: liveRuntime,
            onSelect: onFork,
          },
        ]
      : []),
    ...(onRename === undefined
      ? []
      : [
          {
            id: "rename",
            label: "重命名",
            icon: <PencilIcon className="ui-icon-16" />,
            onSelect: onRename,
          },
        ]),
    {
      id: "star",
      label: star.starred ? "取消星标" : "星标",
      icon: star.starred ? <StarFilledIcon className="ui-icon-16 text-session-star" /> : <StarOutlineIcon className="ui-icon-16" />,
      onSelect: star.toggle,
    },
    {
      id: "pin",
      label: pin.pinned ? "取消置顶" : "置顶",
      icon: pin.pinned ? <PinOffIcon className="ui-icon-16" /> : <PinIcon className="ui-icon-16" />,
      onSelect: pin.toggle,
    },
    ...(projectService?.sessions.sessionActions() ?? []).map(
      ({ id, label, Icon, run }) => ({
        id,
        label,
        icon: <Icon className="ui-icon-16" />,
        onSelect: () =>
          run({
            workspacePath: path,
            sessionId: session.id,
            title: session.title,
          }),
      }),
    ),
    { type: "separator" },
    {
      id: "archive",
      label: liveRuntime ? "归档（会话运行中，暂不可归档）" : "归档",
      icon: <ArchiveIcon className="ui-icon-16" />,
      disabled: liveRuntime,
      onSelect: onArchive,
    },
  ];
}

function useSessionInlineRename(path: string, session: SessionSummary) {
  const projectService = useProject();
  const catalogOwner = useProjectCatalog((state) => state.agentKey);
  return useSessionRename(sessionPinKey(path, session.id, catalogOwner ?? undefined), session.title, (draft) =>
    catalogOwner === null ? undefined : projectService?.sessions.renameSession(catalogOwner, session.id, draft, path),
  );
}

function SessionRenameInput({ rename }: { readonly rename: ReturnType<typeof useSessionRename> }) {
  return (
    <span className="-ml-1 min-w-0 flex-1">
      <input
        autoFocus
        value={rename.draft}
        aria-label="重命名会话"
        aria-invalid={rename.error ? true : undefined}
        readOnly={rename.saving}
        onChange={(event) => rename.setDraft(event.target.value)}
        onKeyDown={rename.onKeyDown}
        onBlur={rename.onBlur}
        className={`${fieldSurfaceClass} block w-full px-1 py-0 text-ui-base caret-ink`}
      />
      {rename.error && <span role="alert" className="block text-ui-sm text-danger-ink">改名未保存，按回车重试。{rename.error}</span>}
    </span>
  );
}

function SessionRowTitle({ starred, rename, children }: {
  readonly starred: boolean;
  readonly rename: ReturnType<typeof useSessionRename>;
  readonly children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      {starred && (
        <span role="img" aria-label="已星标" className="shrink-0 text-session-star">
          <StarOutlineIcon
            className="ui-icon-16 stroke-session-star-outline"
            strokeWidth={2.1}
            fill="currentColor"
            fillOpacity={0.07}
          />
        </span>
      )}
      {rename.renaming ? <SessionRenameInput rename={rename} /> : children}
    </span>
  );
}

function SessionRowBody({
  active,
  renaming,
  hint,
  statusId,
  className,
  onOpen,
  children,
}: {
  readonly active: boolean;
  readonly renaming: boolean;
  readonly hint?: string;
  readonly statusId?: string;
  readonly className: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  if (renaming) return <div className={className}>{children}</div>;
  return (
    <NavigationRow
      layout="compound"
      aria-current={active ? "true" : undefined}
      aria-describedby={statusId}
      data-hint={hint}
      onClick={onOpen}
      className={`${className} cursor-pointer`}
    >
      {children}
    </NavigationRow>
  );
}

/**
 * 置顶键 → 可渲染的行数据：键里存的是 pathKey 归一路径，展示/打开要用
 * 会话缓存里的**原样路径**（大小写保真，非 Windows 文件系统不吃小写），
 * 按归一键反查；缓存缺失（冷启动历史未回填完）时标题回落「会话」，
 * 行仍可点（openSessionFromEntry 自带失败回滚）。键形状损坏的丢弃。
 */
function resolvePinnedSession(
  key: string,
  sessionsByPath: Readonly<Record<string, readonly SessionSummary[]>>,
  agentKey?: string,
): { readonly path: string; readonly session: SessionSummary } | null {
  const parsed = parseSessionPinKey(key);
  if (!parsed || parsed.agentKey !== agentKey) return null;
  const storedPath = parsed.path;
  const sessionId = parsed.sessionId;
  const cached = Object.entries(sessionsByPath).find(
    ([path]) => pathKey(path) === storedPath,
  );
  const session = cached?.[1].find((item) => item.id === sessionId);
  return {
    path: cached?.[0] ?? storedPath,
    session: session ?? { id: sessionId, title: "会话", updatedAt: null },
  };
}

function SessionPinAction({ pin }: { readonly pin: ReturnType<typeof useSessionPin> }) {
  const { pinned, toggle } = pin;
  const label = pinned ? "取消置顶会话" : "置顶会话";
  const hint = hintTooltipProps(label);
  return (
    <IconButton iconSize="compact"
      type="button"
      aria-label={label}
      aria-pressed={pinned}
      {...hint}
      className={`${sessionRowActionClass} text-ink-soft hover:text-ink`}
      onClick={(event) => {
        event.stopPropagation();
        toggle();
      }}
    >
      {pinned ? (
        <PinOffIcon className="ui-icon-16" />
      ) : (
        <PinIcon className="ui-icon-16" />
      )}
    </IconButton>
  );
}

/** 行尾归档动作（ZCode hover-actions 同位）：hover/键盘聚焦浮现，图标带
 *  「归档任务」悬停提示；运行中（后台保活正在干活）禁用——藏起来会让用户
 *  失去唯一入口。归档写本机覆盖层，设置页「归档管理」可恢复。 */
function SessionArchiveAction({
  path,
  sessionId,
  confirming,
  setConfirming,
}: {
  readonly path: string;
  readonly sessionId: string;
  readonly confirming: boolean;
  readonly setConfirming: (value: boolean) => void;
}) {
  const projectService = useProject();
  const busySessionIds = useContext(BusySessionsContext);
  const liveRuntime = busySessionIds(
    projectService?.sessions.catalog.getState().agentKey ?? undefined,
    path,
  ).has(sessionId);
  const agentKey = useCatalogOwner();
  const activityStatus = useProjectActivity(
    (state) =>
      state.entries[sessionActivityKey(path, sessionId, agentKey)]?.status,
  );
  const hint = !liveRuntime
    ? "归档任务"
    : activityStatus === "waiting"
      ? "归档任务（会话有待处理审批，暂不可归档）"
      : "归档任务（会话回合运行中，暂不可归档）";
  return (
    <ConfirmIconAction
      label={hint}
      icon={<ArchiveIcon className="ui-icon-16" />}
      confirmLabel="确认归档"
      disabled={liveRuntime}
      confirming={confirming}
      setConfirming={setConfirming}
      revealClassName={sessionRowActionReveal}
      onConfirm={() => {
        const owner = projectService?.sessions.catalog.getState().agentKey ?? undefined;
        if (!busySessionIds(owner, path).has(sessionId))
          void projectService?.sessions.archiveWithNotice(path, sessionId);
      }}
    />
  );
}

function containsSession(session: SessionSummary, id: string): boolean {
  return session.id === id || !!session.children?.some((child) => containsSession(child, id));
}

/** 三种会话行共用菜单与行尾操作。置顶行显示钉子，最近行在副行显示所属项目和分组。 */
const SessionRow = memo(function SessionRow({
  path,
  session,
  menu,
  variant = "project",
  display,
  groupTitle,
  archiveDirection,
}: {
  readonly path: string;
  readonly session: SessionSummary;
  readonly menu: SidebarMenuApi;
  readonly variant?: "project" | "pinned" | "recent";
  readonly display?: Omit<SessionGroupMember, "sessionId">;
  readonly groupTitle?: string;
  readonly archiveDirection?: "archive" | "restore";
}) {
  const projectService = useProject();
  const busySessionIds = useContext(BusySessionsContext);
  const selectedId = useSelectedSession(path, (id) => containsSession(session, id));
  const isActive = selectedId === session.id;
  const rename = useSessionInlineRename(path, session);
  const star = useSessionStar(path, session.id);
  const pin = useSessionPin(path, session.id);
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const [forkConfirm, setForkConfirm] = useState<SessionForkSelection | null>(
    null,
  );
  const statusId = useId();
  const agentKey = useCatalogOwner();
  const archiveRowRef = useSessionArchiveMotion(archiveDirection);
  const exiting = archiveDirection === "archive";
  const supportsFork = useProjectCatalog((state) => state.supportsFork === true);
  const activity = useProjectActivity(
    (state) => state.entries[sessionActivityKey(path, session.id, agentKey)],
  );

  const recent = variant === "recent";
  const context = [path, groupTitle, display?.title].filter(Boolean).join(" · ");
  const menuEntries = () =>
    buildSessionMenuEntries(
      projectService,
      busySessionIds,
      path,
      session,
      rename.start,
      () => setArchiveConfirm(true),
      star,
      pin,
      agentKey && supportsFork && !session.pendingFork && projectService?.sessions.forkSession
        ? () =>
            setForkConfirm({
              target: { workspacePath: path, sessionId: session.id, agentKey },
              title: session.title,
            })
        : undefined,
      display?.open,
    );
  const row = (
    <li
      ref={archiveRowRef}
      inert={exiting}
      aria-hidden={exiting || undefined}
      data-session-archive-motion={archiveDirection}
      data-selection-key={JSON.stringify([pathKey(path), session.id])}
      style={archiveDirection ? { overflow: "clip" } : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        menu.openAtPointer(
          event.clientX,
          event.clientY,
          "会话菜单",
          menuEntries(),
        );
      }}
      onKeyDown={(event) => {
        if (isContextMenuKey(event)) {
          event.preventDefault();
          menu.openAtRect(
            event.currentTarget.getBoundingClientRect(),
            "会话菜单",
            menuEntries(),
          );
        }
      }}
      className={`group ${sessionRowFrameClass} ${
        isActive ? rowSelectedClass : "hover:bg-hover"
      }`}
    >
      <SessionRowBody
        active={isActive}
        renaming={rename.renaming}
        statusId={archiveConfirm ? undefined : statusId}
        hint={variant === "project" ? undefined : context}
        onOpen={() => {
          if (display?.open) display.open();
          else void projectService?.sessions.openSessionFromEntry(path, session.id);
        }}
        className="flex min-h-[30px] min-w-0 flex-1 items-center gap-2.5 py-0.5 pl-2.5 text-left"
      >
        {recent && <FolderGlyph isExpanded={false} className="ui-icon-16 shrink-0 text-ink-subtle" />}
        {variant === "pinned" && (
          <PinIcon className="ui-icon-16 shrink-0 text-ink-subtle" aria-hidden="true" />
        )}
        <SessionRowTitle starred={star.starred} rename={rename}>
          <SidebarItemTitle
            overflow="fade"
            hint={!recent && display && display.title !== session.title ? session.title : undefined}
          >
            {recent ? session.title : (display?.title ?? session.title)}
            {!recent && display?.note ? <span className="text-ink-mute"> · {display.note}</span> : null}
          </SidebarItemTitle>
        </SessionRowTitle>
        {recent && (
          <span className="sr-only">
            {basenameOf(path)}{display ? ` · ${groupTitle} · ${display.title}` : null}
          </span>
        )}
      </SessionRowBody>
      <div
        className={`${sessionRowActionsClass} ${archiveConfirm ? "" : sessionRowActionsReveal}`}
      >
        {!archiveConfirm && (
          <>
            <SessionStarAction star={star} />
            <SessionPinAction pin={pin} />
          </>
        )}
        <SessionArchiveAction
          path={path}
          sessionId={session.id}
          confirming={archiveConfirm}
          setConfirming={setArchiveConfirm}
        />
      </div>
      {!archiveConfirm && (
        <div
          id={statusId}
          data-session-row-status
          className={`${sessionRowStatusClass} ${sessionRowStatusReveal}`}
        >
          {display?.attention ? (
            <StatusDot
              tone={display.attentionTone ?? "warn"}
              label={display.attention}
              hint={display.attention}
              className="ui-icon-8"
            />
          ) : (
            <SessionActivityBadge activity={activity} />
          )}
        </div>
      )}
      {forkConfirm && (
        <SessionForkDialog
          {...forkConfirm}
          onClose={() => setForkConfirm(null)}
        />
      )}
    </li>
  );
  if (!agentKey || exiting || (!session.pendingFork && !session.children?.length))
    return row;
  return (
    <>
      {row}
      <SessionChildren
        path={path}
        agentKey={agentKey}
        parent={session}
        activeId={selectedId}
      />
    </>
  );
});

/** 分组行的状态：运行中转圈、失败红点、已停止灰点；其余不占位。 */
function SessionGroupStatusBadge({ status }: { readonly status: SessionGroup["status"] }) {
  if (status === "running") return <SessionRunningIndicator />;
  if (status === "failed") {
    return <StatusDot tone="danger" label="失败" hint="失败" className="ui-icon-8" />;
  }
  if (status === "stopped") {
    return <StatusDot tone="neutral" label="已停止" hint="已停止" className="ui-icon-6" />;
  }
  return null;
}

/** 会话分组行（扩展点 sessionGroups 的渲染）：箭头展开 / 收起组内会话，点标题打开分组的页面；
 *  收起时显示提醒胶囊或会话数。 */
function SessionGroupNode({
  path,
  item,
  menu,
}: {
  readonly path: string;
  readonly item: Extract<SessionChildItem, { kind: "group" }>;
  readonly menu: SidebarMenuApi;
}) {
  const { group, members } = item;
  const archiveMotionForRow = useArchiveMotionForRow(useCatalogOwner());
  const statusId = useId();
  const [expanded, setExpanded] = useState(group.defaultExpanded ?? false);
  const [showDone, setShowDone] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  // 做完的会话收进组尾的「已完成」折叠区；全部做完时不再拆分。
  const current = members.filter(({ member }) => !member.done);
  const done = current.length > 0 ? members.filter(({ member }) => member.done) : [];
  const shown = done.length > 0 ? current : members;
  // 打开的会话在组里（含「已完成」区）时自动展开到它；只在它刚成为当前会话时展开一次，
  // 之后用户仍可以收起。
  const inside = useSelectedSession(path, (id) =>
    members.some(({ member }) => member.sessionId === id),
  );
  const [revealed, setRevealed] = useState("");
  if (inside !== revealed) {
    setRevealed(inside);
    if (inside) {
      setExpanded(true);
      if (done.some(({ member }) => member.sessionId === inside)) setShowDone(true);
    }
  }
  const chevron = (
    <ChevronRightIcon className={`ui-icon-14 ${treeChevronClass} ${expanded ? "rotate-90" : ""}`} />
  );
  const renderMember = ({ member, session }: (typeof members)[number]) => (
    <SessionRow
      key={member.sessionId}
      path={path}
      session={session}
      menu={menu}
      display={member}
      archiveDirection={archiveMotionForRow(path, session.id)}
    />
  );
  return (
    <li className="flex min-w-0 flex-col">
      <div className={`${sessionRowFrameClass} transition-colors hover:bg-surface-hover`}>
        {group.open && (
          <IconButton
            iconSize="compact"
            type="button"
            aria-expanded={expanded}
            aria-label={`${expanded ? "收起" : "展开"} ${group.title}`}
            onClick={() => setExpanded(!expanded)}
            className={`ml-1 flex shrink-0 cursor-pointer items-center justify-center rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
          >
            {chevron}
          </IconButton>
        )}
        <NavigationRow
          layout="compound"
          aria-expanded={group.open ? undefined : expanded}
          aria-label={`${group.title}，${members.length} 个会话`}
          aria-describedby={confirmArchive ? undefined : statusId}
          data-hint={group.open ? group.openLabel ?? "打开" : undefined}
          onClick={() => {
            if (group.open) {
              group.open();
            } else {
              setExpanded(!expanded);
            }
          }}
          className={`cursor-pointer items-center gap-2 py-1 ${group.open ? "pl-0.5" : "pl-2"}`}
        >
          {!group.open && <span aria-hidden="true" className="flex shrink-0">{chevron}</span>}
          <span className="flex min-w-0 items-center gap-1.5">
            <WorkflowIcon aria-hidden="true" className="ui-icon-14 shrink-0 text-ink-mute" />
            <SidebarItemTitle>{group.title}</SidebarItemTitle>
            {group.status === "running" && !(expanded && shown.length > 0) && (
              <SessionGroupStatusBadge status={group.status} />
            )}
          </span>
        </NavigationRow>
        {group.archive ? (
          <ConfirmIconAction
            label={group.archiveLabel ?? "归档"}
            icon={<ArchiveIcon className="ui-icon-16" />}
            confirming={confirmArchive}
            setConfirming={setConfirmArchive}
            onConfirm={group.archive}
            className={confirmArchive ? "" : sessionRowActionsReveal}
            revealClassName={sessionRowActionReveal}
          />
        ) : null}
        {!confirmArchive && (() => {
          const childShowsAttention = expanded && shown.some(({ member }) => member.attention !== undefined);
          const showGroupAttention = Boolean(group.attention) && !childShowsAttention;
          const rightStatus = showGroupAttention ? (
            <StatusDot
              tone={group.attentionTone ?? "warn"}
              label={group.attention}
              hint={group.attention}
              className="ui-icon-8"
            />
          ) : group.status === "failed" || group.status === "stopped" ? (
            <SessionGroupStatusBadge status={group.status} />
          ) : null;
          if (!rightStatus) return null;
          return (
            <div
              id={statusId}
              data-session-row-status
              className={`${sessionRowStatusClass} ${group.archive ? sessionRowStatusReveal : ""}`}
            >
              {rightStatus}
            </div>
          );
        })()}
      </div>
      <TreeBranch open={expanded}>
        <ul className="ml-3 flex flex-col gap-0.5 border-l border-line pl-2.5" aria-label={`${group.title} 的会话`}>
          {members.length === 0 ? (
            <li className="py-0.5 pl-2.5 text-ui-sm text-ink-ghost">尚无会话</li>
          ) : (
            shown.map(renderMember)
          )}
          {done.length > 0 ? (
            <li className="flex min-w-0 flex-col">
              <NavigationRow
                layout="tree"
                aria-expanded={showDone}
                aria-label={`已完成的会话，${done.length} 个`}
                onClick={() => setShowDone(!showDone)}
                className="cursor-pointer text-ink-mute hover:text-ink-soft"
              >
                <span className="flex ui-icon-16 shrink-0 items-center justify-center">
                  <ChevronRightIcon className={`ui-icon-12 ${treeChevronClass} ${showDone ? "rotate-90" : ""}`} />
                </span>
                已完成 · {done.length}
              </NavigationRow>
              <TreeBranch open={showDone}>
                <ul className="flex flex-col gap-0.5 pl-4" aria-label={`${group.title} 已完成的会话`}>
                  {done.map(renderMember)}
                </ul>
              </TreeBranch>
            </li>
          ) : null}
        </ul>
      </TreeBranch>
    </li>
  );
}

/** 一个项目下的会话和工作流共用同一组树线。 */
const ProjectChildren = memo(function ProjectChildren({
  path,
  sessions,
  menu,
}: {
  readonly path: string;
  readonly sessions: readonly SessionSummary[] | undefined;
  readonly menu: SidebarMenuApi;
}) {
  const projectService = useProject();
  const exclude = useProjectSessionFilter(path, true);
  const owner = useCatalogOwner();
  const archiveMotionForRow = useArchiveMotionForRow(owner);
  const starredSessions = useWorkspaceValue((state) => state.starredSessions);
  const status = useProjectCatalog(
    (state) => state.statusByPath[pathKey(path)],
  );
  const limit = useProjectSidebarValue(
    (state) => state.sessionListLimits[path] ?? SESSION_LIST_PAGE_SIZE,
  );
  const collapseSessionList = useProjectSidebarValue((state) => state.collapseSessionList);
  const expandSessionList = useProjectSidebarValue(
    (state) => state.expandSessionList,
  );
  const groups = useSessionGroups(path);
  useEffect(() => {
    if (status === undefined)
      void projectService?.sessions.preloadSessionList(path);
  }, [path, projectService, status]);
  const feedback =
    status?.state === "error" ? (
      <div className="ml-2 pl-2 pt-1 text-ui-sm text-ink-ghost">
        <p>获取会话失败：{status.message}</p>
        <ActionButton
          tone="secondary"
          size="compact"
          type="button"
          onClick={() => void projectService?.sessions.preloadSessionList(path, true)}
        >
          重试
        </ActionButton>
      </div>
    ) : status?.state === "ready" && status.incomplete ? (
      <p className="ml-2 pl-2 pt-1 text-ui-sm text-ink-ghost">
        会话列表或子会话未完整读取，已保留本地历史。
      </p>
    ) : status?.state === "unsupported" ? (
      <p className="ml-2 pl-2 pt-1 text-ui-sm text-ink-ghost">
        当前 Agent 不支持查询历史会话
      </p>
    ) : null;
  if ((sessions === undefined || sessions.length === 0) && groups.length === 0) {
    return (
      <>
        {feedback ?? (
          <p className="ml-2 pl-2 pt-1 text-ui-sm text-ink-ghost">
            {status?.state !== "ready"
              ? "正在获取会话…"
              : "暂无历史会话"}
          </p>
        )}
      </>
    );
  }
  // 先排除归档和置顶，再分组、提升星标并分页，保留完整历史缓存。
  const items = arrangeSessionChildren(sessions ?? [], groups, exclude);
  if (items.length === 0) {
    return feedback ?? <p className="ml-2 pl-2 pt-1 text-ui-sm text-ink-ghost">暂无其他会话</p>;
  }
  // 分页呈现：默认最近 SESSION_LIST_PAGE_SIZE 条，「加载更多」逐页纳新；
  // 只裁显示不裁数据——store 仍持有全量列表，连接回填不受影响
  const { visible, hiddenCount, ordinaryCount } = prioritizeStarredSessions(
    items,
    (id) => starredSessions.length > 0 && starredSessions.includes(sessionPinKey(path, id, owner)),
    limit,
  );

  return (
    <ul className="project-session-list flex flex-col gap-0.5">
      {feedback ? <li>{feedback}</li> : null}
      {visible.map((item) =>
        item.kind === "group" ? (
          <SessionGroupNode
            key={`group:${item.group.id}`}
            path={path}
            item={item}
            menu={menu}
          />
        ) : (
          <SessionRow
            key={item.session.id}
            path={path}
            session={item.session}
            display={item.display}
            archiveDirection={archiveMotionForRow(path, item.session.id)}
            menu={menu}
          />
        ),
      )}
      {ordinaryCount > SESSION_LIST_PAGE_SIZE ? (
        <li>
          <NavigationRow
            layout="compound"
            onClick={() => {
              if (hiddenCount > 0) expandSessionList(path);
              else collapseSessionList(path);
            }}
            className="min-h-[30px] w-full items-center justify-between gap-1 px-2.5 py-0.5 text-ui-sm text-ink-subtle hover:bg-hover hover:text-ink"
          >
            <span className="truncate">
              {hiddenCount > 0
                ? `再显示 ${Math.min(hiddenCount, SESSION_LIST_PAGE_SIZE)} 条`
                : `收起至最近 ${SESSION_LIST_PAGE_SIZE} 条`}
            </span>{" "}
            <span className="shrink-0 text-ui-xs tabular-nums">
              {hiddenCount > 0 ? `剩余 ${hiddenCount}` : `共 ${ordinaryCount} 条`}
            </span>
          </NavigationRow>
        </li>
      ) : null}
    </ul>
  );
});

/** 分组标题行尾的视角切换钮（项目 / 最近会话单选）：原独立列表头在项目
 *  视角与分组头「项目」标题重复，并入分组头（+ 左侧）。 */
function TreeViewSwitchButton({
  viewMenuOpen,
  onToggleViewMenu,
}: {
  readonly viewMenuOpen: boolean;
  readonly onToggleViewMenu: (trigger: HTMLButtonElement) => void;
}) {
  const hint = hintTooltipProps("切换视角");
  return (
    <IconButton iconSize="compact"
      type="button"
      aria-label="切换视角"
      aria-haspopup="menu"
      aria-expanded={viewMenuOpen}
      {...hint}
      onClick={(event) => {
        onToggleViewMenu(event.currentTarget);
      }}
      className={TREE_HEADER_BUTTON_CLASS}
    >
      <ListFilterIcon className="ui-icon-14" />
    </IconButton>
  );
}

/** 分组标题行尾的【+】（ZCode PurposeSections.tsx:122-137：新建入口住在
 *  各分区标题行尾，不在列表头）。两个分组共用同一面板与 store 开关，
 *  点击时把触发器登记进共享 ref（面板的外部点击判定要排除它）。 */
function SectionAddButton({
  triggerRef,
}: {
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const isAddPanelOpen = useProjectSidebarValue((state) => state.isAddPanelOpen);
  const toggleAddPanel = useProjectSidebarValue((state) => state.toggleAddPanel);
  const hint = hintTooltipProps("新建会话或添加项目");
  return (
    <IconButton iconSize="compact"
      type="button"
      aria-label="新建会话或添加项目"
      aria-haspopup="true"
      aria-expanded={isAddPanelOpen}
      {...hint}
      onClick={(event) => {
        triggerRef.current = event.currentTarget;
        toggleAddPanel();
      }}
      className={TREE_HEADER_BUTTON_CLASS}
    >
      <PlusIcon className="ui-icon-14" />
    </IconButton>
  );
}

/** 分组的折叠箭头常显，次要操作在悬停或键盘聚焦时显示。 */
function TreeSection({
  title,
  revealOnAdd,
  action,
  children,
}: {
  readonly title: string;
  readonly revealOnAdd?: readonly string[];
  readonly action?: React.ReactNode;
  children: React.ReactNode;
}) {
  // 只在新增置顶项时打开，刷新标题和状态不影响用户的折叠选择。
  const [collapsedAt, setCollapsedAt] = useState<ReadonlySet<string> | null>(null);
  const isCollapsed = collapsedAt !== null;
  if (collapsedAt && revealOnAdd?.some((key) => !collapsedAt.has(key))) {
    setCollapsedAt(null);
  }
  return (
    <section aria-label={title === "置顶" ? "置顶分组" : title} className="group/section min-w-0">
      <div className="mb-1 flex min-h-7 min-w-0 items-center">
        <NavigationRow
          layout="compound"
          aria-expanded={!isCollapsed}
          onClick={() => {
            setCollapsedAt(isCollapsed ? null : new Set(revealOnAdd));
          }}
          className="min-h-7 items-center gap-1.5 px-2 text-ui-base font-medium text-ink-mute hover:text-ink focus-visible:text-ink"
        >
          <span className="min-w-0 truncate">{title}</span>
          <ChevronRightIcon className={`ui-icon-14 shrink-0 text-ink-soft ${treeChevronClass} ${isCollapsed ? "" : "rotate-90"}`} />
        </NavigationRow>
        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-within/section:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100">
          {action}
        </div>
      </div>
      <TreeBranch open={!isCollapsed}>
        {children}
      </TreeBranch>
    </section>
  );
}

/** 项目和会话共用一个置顶分组。 */
function PinnedSection({ menu, paths, children }: {
  readonly paths: readonly string[];
  readonly menu: SidebarMenuApi;
  readonly children: ReactNode;
}) {
  const agentKey = useCatalogOwner();
  const archiveMotionForRow = useArchiveMotionForRow(agentKey);
  const pinnedSessions = useWorkspaceValue((state) => state.pinnedSessions);
  const project = useProject();
  const groupsByPath = useRegisteredSnapshot(project?.sessions.groups, (state) => state?.byPath);
  const sessionsByPath = useSessionLists();
  const isArchived = useArchiveFilter(true);
  // 已归档的会话从置顶带一并隐藏（归档 = 侧栏三列表全部收起，唯一出口
  // 是设置页「归档管理」）；键形状与归档覆盖层一致，可直接比对
  const rows = pinnedSessions.flatMap((key) => {
    const row = resolvePinnedSession(key, sessionsByPath, agentKey);
    if (!row || isArchived(row.path, row.session.id)) return [];
    const membership = findSessionGroupMembership(groupsByPath?.[pathKey(row.path)] ?? emptyGroups, row.session.id);
    return [{ ...row, key, membership }];
  });
  if (!rows.length && !children) return null;
  return (
    <TreeSection title="置顶" revealOnAdd={[...paths, ...rows.map((row) => row.key)]}>
      {rows.length > 0 && (
        <ul aria-label="置顶任务" className="flex flex-col gap-0.5">
          {rows.map((row) => (
            <SessionRow
              variant="pinned"
              key={row.key}
              display={row.membership?.member}
              groupTitle={row.membership?.group.title}
              path={row.path}
              session={row.session}
              archiveDirection={archiveMotionForRow(row.path, row.session.id)}
              menu={menu}
            />
          ))}
        </ul>
      )}
      {children}
    </TreeSection>
  );
}

function ProjectsView({
  conversationPage,
  menu,
  viewMenuOpen,
  onToggleViewMenu,
}: {
  readonly conversationPage: boolean;
  readonly menu: SidebarMenuApi;
  readonly viewMenuOpen: boolean;
  readonly onToggleViewMenu: (trigger: HTMLButtonElement) => void;
}) {
  const recentWorkspaces = useWorkspaceValue((state) => state.recentWorkspaces);
  const pinnedPaths = useWorkspaceValue((state) => state.pinnedPaths);
  const sessionsByPath = useSessionLists();
  const contextPath = useProjectPageValue((state) => state.contextPath);
  const expandedOverrides = useProjectSidebarValue(
    (state) => state.expandedOverrides,
  );
  const isAddPanelOpen = useProjectSidebarValue((state) => state.isAddPanelOpen);
  const closeAddPanel = useProjectSidebarValue((state) => state.closeAddPanel);
  const revealedPath = useProjectSidebarValue((state) => state.revealedPath);
  const addTriggerRef = useRef<HTMLButtonElement | null>(null);

  const pinnedKeys = new Set(pinnedPaths.map(pathKey));
  const recentOnly = recentWorkspaces.filter(({ path }) => !pinnedKeys.has(pathKey(path)));

  function renderProject(path: string, isPinned: boolean): React.ReactNode {
    const sessions =
      sessionsByPath[path] ??
      Object.entries(sessionsByPath).find(
        ([key]) => pathKey(key) === pathKey(path),
      )?.[1];
    const key = pathKey(path);
    const isExpanded = revealedPath === key || expandedOverrides[key] === true;
    // 选中是「内容区正在显示谁」，全树只有一个：
    // - 会话视图 → 高亮的是那个会话行（项目行只算展开的父节点）；
    // - 总览 → 高亮的是项目行。
    // 两者同时亮会让「当前在这」变成两个答案，且相邻两块底色叠在一起。
    const isSelected =
      pathKey(contextPath ?? "") === pathKey(path) && !conversationPage;
    return (
      <li key={pathKey(path)} className="min-w-0">
        <ProjectNodeRow
          path={path}
          isPinned={isPinned}
          isExpanded={isExpanded}
          isSelected={isSelected}
          sessions={sessions}
          menu={menu}
        />
        <TreeBranch open={isExpanded}>
          <ProjectChildren path={path} sessions={sessions} menu={menu} />
        </TreeBranch>
      </li>
    );
  }

  return (
    <div className="relative flex flex-col gap-4 px-3">
      {/* 新建面板：零高绝对定位壳挂树体顶部，面板从列表顶端下探
          （触发器在分组标题行尾，壳与分组头同宽） */}
      {isAddPanelOpen && (
        <div className="absolute inset-x-0 top-0 z-40">
          <AddProjectPanel
            onClose={closeAddPanel}
            triggerRef={addTriggerRef}
          />
        </div>
      )}
      <PinnedSection menu={menu} paths={pinnedPaths}>
        {pinnedPaths.length > 0 ? (
          <ul aria-label="置顶" className="flex flex-col gap-0.5">
            {pinnedPaths.map((path) => renderProject(path, true))}
          </ul>
        ) : null}
      </PinnedSection>

      <TreeSection
        title="项目"
        action={
          <div className="flex items-center gap-1">
            <TreeViewSwitchButton
              viewMenuOpen={viewMenuOpen}
              onToggleViewMenu={onToggleViewMenu}
            />
            <SectionAddButton triggerRef={addTriggerRef} />
          </div>
        }
      >
        <ul className="flex flex-col gap-0.5">
          {recentOnly.map((entry) => renderProject(entry.path, false))}
        </ul>
      </TreeSection>

      {/* 冷启动时提示分组头的添加入口 */}
      {pinnedPaths.length === 0 && recentOnly.length === 0 ? (
        <p className="px-2.5 py-2 text-ui-base leading-relaxed text-ink-subtlest">
          还没有项目，点分组标题行的 ＋ 添加
        </p>
      ) : null}
    </div>
  );
}

/** 会话视角：跨项目的「最近活跃会话」扁平列表（updatedAt 降序）。 */
function SessionsView({ menu }: { readonly menu: SidebarMenuApi }) {
  const setTreeViewMode = useProjectSidebarValue((state) => state.setTreeViewMode);
  const archiveMotionForRow = useArchiveMotionForRow(useCatalogOwner());
  const project = useProject();
  const groupsByPath = useRegisteredSnapshot(project?.sessions.groups, (state) => state?.byPath);
  const sessionsByPath = useSessionLists();
  const isArchived = useArchiveFilter(true);
  // 最近列表的职责就是「最近在用的几个」，已归档的会话排除在外
  const entries = flattenRecentSessions(sessionsByPath).filter(
    (entry) => !isArchived(entry.path, entry.session.id),
  );

  if (entries.length === 0) {
    // 空态给行动出口：会话记录只会因「进过项目」而产生，这里指向项目视角
    return (
      <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
        <p className="text-ui-base leading-relaxed text-ink-subtlest">
          暂无会话记录。
          <br />
          进入任意项目发起一次对话，这里会按最近活跃排序。
        </p>
        <ActionButton
          tone="secondary"
          size="compact"
          type="button"
          onClick={() => {
            setTreeViewMode("projects");
          }}
        >
          去项目列表
        </ActionButton>
      </div>
    );
  }
  return (
    <nav aria-label="最近活跃会话">
      <ul className="flex flex-col gap-0.5">
        {entries.map(({ path, session }) => {
          const membership = findSessionGroupMembership(groupsByPath?.[pathKey(path)] ?? emptyGroups, session.id);
          return (
            <SessionRow
              key={`${path}-${session.id}`}
              variant="recent"
              path={path}
              session={session}
              menu={menu}
              display={membership?.member}
              groupTitle={membership?.group.title}
              archiveDirection={archiveMotionForRow(path, session.id)}
            />
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * 树头部/分组头的小方钮（视角菜单、【+】动作位共用）。
 */
const TREE_HEADER_BUTTON_CLASS = `flex shrink-0 items-center justify-center rounded-control text-ink-subtle transition-colors hover:bg-hover hover:text-ink ${keyboardFocusClass}`;

/** 两种视角复用分组头、会话行和单例菜单。 */
const noBusySessions: ReadonlySet<string> = new Set();
const BusySessionsContext = createContext<ProjectService["sessions"]["busySessionIds"]>(() => noBusySessions);

export function ProjectTree({
  project,
}: { readonly project?: ProjectService } = {}) {
  return (
    <BusySessionsContext.Provider value={project ? (owner, path) => project.sessions.busySessionIds(owner, path) : () => noBusySessions}>
      <ProjectTreeContent />
    </BusySessionsContext.Provider>
  );
}

/** 会话切换只移动底色，避免每次都从树根重建项目、菜单和会话列表。 */
function SessionSelection({ scope }: { readonly scope: string }) {
  const agentKey = useCatalogOwner();
  const contextPath = useProjectPageValue((state) => state.conversationPage ? state.contextPath : null);
  const selected = useSessionValue((state) =>
    state.agentKey === agentKey ? state.openingSessionId ?? state.activeSessionId : null,
  );
  const selection = useSlidingSelection(
    contextPath && selected ? JSON.stringify([pathKey(contextPath), selected]) : null,
    scope,
  );
  return <span ref={selection} hidden aria-hidden="true" className="selection-slide bg-selected" />;
}

function ProjectTreeContent() {
  const treeViewMode = useProjectSidebarValue((state) => state.treeViewMode);
  const agentKey = useCatalogOwner();
  const project = useProject();
  const archive = useRegisteredSnapshot(project?.sessions.archive, (state) => state);
  const scope = JSON.stringify([agentKey, treeViewMode]);
  const archiveMotion = useArchiveMotion(archive, scope);
  const setTreeViewMode = useProjectSidebarValue((state) => state.setTreeViewMode);
  // 内容区当前视图：决定树的选中落点是项目行还是会话行（见文件头说明）
  const conversationPage = useProjectPageValue((state) => state.conversationPage);
  const { menu, api, open } = useSidebarMenuController();

  const viewMenuOpen = menu !== null && menu.id === "view-menu";

  const openViewMenu = useCallback(
    (trigger: HTMLButtonElement) => {
      // 视角切换菜单（ZCode radio 组形态：当前视角打勾）
      const entries: ContextMenuEntry[] = [
        {
          id: "projects",
          label: "项目",
          radio: true,
          selected: treeViewMode === "projects",
          icon: (
            <FolderGlyph
              isExpanded={false}
              className="ui-icon-16 text-ink-subtle"
            />
          ),
          onSelect: () => {
            setTreeViewMode("projects");
          },
        },
        {
          id: "sessions",
          label: "最近会话",
          radio: true,
          selected: treeViewMode === "sessions",
          icon: <ClockIcon className="ui-icon-16 text-ink-subtle" />,
          onSelect: () => {
            setTreeViewMode("sessions");
          },
        },
      ];
      open("view-menu", "切换视角", entries, { trigger });
    },
    [open, setTreeViewMode, treeViewMode],
  );

  const toggleViewMenu = useCallback(
    (trigger: HTMLButtonElement) => {
      if (viewMenuOpen) {
        api.dismiss();
        return;
      }
      openViewMenu(trigger);
    },
    [api, openViewMenu, viewMenuOpen],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 收起时由工作区顶栏提供新建入口。 */}
      <div className="shrink-0 px-3 pt-1.5 pb-3">
        <NewTaskButtonGroup />
      </div>
      <div className="flex min-h-0 flex-1 flex-col pt-1">
        {/* 树体：视角决定内容（项目树 / 跨项目最近会话）；
            仅纵向滚动 + overflow-clip 防焦点滚动（ZCode project-sidebar
            :224-225,:242-246 同因），横向溢出靠文本截断处理 */}
        <div className="relative min-h-0 flex-1 overflow-clip">
          <div className="h-full overflow-x-hidden overflow-y-auto">
            <div className="relative isolate flex flex-col gap-3 pb-3">
              <SessionSelection scope={scope} />
              <ArchiveMotionContext.Provider value={archiveMotion}>
                {treeViewMode === "projects" ? (
                  <ProjectsView
                    conversationPage={conversationPage}
                    menu={api}
                    viewMenuOpen={viewMenuOpen}
                    onToggleViewMenu={toggleViewMenu}
                  />
                ) : (
                  <div className="px-3">
                    <TreeSection
                      title="最近会话"
                      action={
                        <TreeViewSwitchButton
                          viewMenuOpen={viewMenuOpen}
                          onToggleViewMenu={toggleViewMenu}
                        />
                      }
                    >
                      <SessionsView menu={api} />
                    </TreeSection>
                  </div>
                )}
              </ArchiveMotionContext.Provider>
            </div>
          </div>
        </div>
      </div>
      {/* 单例菜单（右键/下拉共用，portal 挂 body 不受侧栏裁剪） */}
      {menu !== null && (
        <ContextMenu
          key={menu.instance}
          entries={menu.entries}
          placement={menu.placement}
          trigger={menu.trigger}
          label={menu.label}
          closing={menu.closing}
          onDismiss={api.dismiss}
        />
      )}
    </div>
  );
}

export default ProjectTree;
