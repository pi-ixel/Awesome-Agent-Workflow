/**
 * Supervisor 页面中间的对话：就是应用的主会话视图，开在 Supervisor 自己的工作目录里，
 * 提问、授权、工具卡片和项目会话一样。
 */
import { createElement, useMemo, useState } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import {
  ArrowLeftIcon,
  BotIcon,
  MessageCirclePlusIcon,
  PanelRightOpenIcon,
  SlidersHorizontalIcon,
} from "../../../shared/ui/icons.tsx";
import { pathKey } from "../../../shared/panelPaths.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { useSupervisor } from "./supervisorHooks.ts";
import { QuickActionsManager } from "./QuickActionsManager.tsx";

const pageLabel = {
  brief: "简报",
  followUps: "跟进项",
  schedules: "定时任务",
  ledger: "账本",
} as const;

export function SupervisorChat() {
  const { store, chat, project, conversationView } = useSupervisor();
  const isPanelOpen = useStore(store, (state) => state.isPanelOpen);
  const panelLabel = useStore(store, (state) => pageLabel[state.page]);
  const { home, error, quickActions } = useStore(chat.state);
  const View = useRegisteredSnapshot(conversationView, (state) => state?.View);
  const activePath = useRegisteredSnapshot(
    project.projects.workspace,
    (workspace) => workspace?.activePath ?? null,
  );
  const shown =
    home !== null &&
    activePath !== null &&
    pathKey(activePath) === pathKey(home);
  // 当前会话是 Supervisor 的、还没说过话时，快捷指令直接摆出来。
  const isEmpty = useRegisteredSnapshot(
    project.conversation.foreground.session,
    (session) => (session?.items.length ?? 0) === 0,
  );
  const [isManaging, setManaging] = useState(false);
  const [isBarOpen, setBarOpen] = useState(false);
  // 空会话时快捷指令就在输入框下方；说过话后从顶栏打开。
  const showBar = !isManaging && shown && !isEmpty && isBarOpen;
  const draftPrompts = useMemo(
    () => quickActions.map(({ label, prompt }) => ({ label, text: prompt })),
    [quickActions],
  );

  return (
    <section
      aria-label="Supervisor 对话"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isManaging ? (
            <IconButton
              iconSize="compact"
              aria-label="返回对话"
              data-hint="返回对话"
              onClick={() => setManaging(false)}
            >
              <ArrowLeftIcon className="ui-icon-14" />
            </IconButton>
          ) : (
            <BotIcon className="ui-icon-14 shrink-0 text-ink-mute" />
          )}
          <h2 className="truncate text-ui-sm font-medium text-ink">
            {isManaging ? "自定义快捷指令" : "对话"}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!isManaging && shown && !isEmpty && quickActions.length > 0 && (
            <ActionButton
              tone={isBarOpen ? "secondary" : "ghost"}
              size="compact"
              aria-expanded={isBarOpen}
              onClick={() => setBarOpen((open) => !open)}
            >
              快捷指令
            </ActionButton>
          )}
          {!isManaging && (
            <IconButton
              iconSize="compact"
              aria-label="自定义快捷指令"
              data-hint="自定义快捷指令"
              onClick={() => {
                setBarOpen(false);
                setManaging(true);
              }}
            >
              <SlidersHorizontalIcon className="ui-icon-14" />
            </IconButton>
          )}
          {!isManaging && home && (
            <IconButton
              iconSize="compact"
              aria-label="新对话"
              data-hint="新对话"
              onClick={() => {
                setBarOpen(false);
                void chat.startNew();
              }}
            >
              <MessageCirclePlusIcon className="ui-icon-14" />
            </IconButton>
          )}
          {!isPanelOpen && (
            <IconButton
              iconSize="compact"
              aria-label={`展开${panelLabel}`}
              data-hint={`展开${panelLabel}`}
              onClick={() => store.setState({ isPanelOpen: true })}
            >
              <PanelRightOpenIcon className="ui-icon-14" />
            </IconButton>
          )}
        </div>
      </header>
      {isManaging ? (
        <QuickActionsManager
          actions={quickActions}
          onSave={chat.saveQuickAction}
          onRemove={chat.removeQuickAction}
          onReset={chat.resetQuickActions}
        />
      ) : (
        <>
          {showBar && quickActions.length > 0 && (
            <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-line px-3 py-2">
              {quickActions.map((item) => (
                <ActionButton
                  key={item.id}
                  tone="secondary"
                  size="compact"
                  data-hint="填进输入框"
                  onClick={() => {
                    setBarOpen(false);
                    chat.fill(item.prompt);
                  }}
                >
                  {item.label}
                </ActionButton>
              ))}
            </div>
          )}
          {error && (
            <Callout
              tone="danger"
              title={error}
              className="mx-3 mt-3"
              onDismiss={() => chat.state.setState({ error: "" })}
            />
          )}
          {home && shown && View ? (
            <div className="relative flex min-h-0 flex-1 flex-col">
              {/* 会话视图由项目插件注入，引用稳定，不是渲染时新建的组件。 */}
              {createElement(View, {
                workspacePath: home,
                extension: null,
                draftPrompts,
              })}
            </div>
          ) : (
            !error && (
              <span
                role="status"
                className="flex items-center gap-2 px-3 py-3 text-ui-xs text-ink-mute"
              >
                {home ? (
                  <>
                    <Spinner className="ui-icon-14 shrink-0" />
                    正在打开…
                  </>
                ) : (
                  "对话暂不可用"
                )}
              </span>
            )
          )}
        </>
      )}
    </section>
  );
}
