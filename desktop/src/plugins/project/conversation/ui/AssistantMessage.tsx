import { replyForkPoint, type AssistantMessageItem } from "../types.ts";
import type { UsageBadgeData } from "../turnUsage.ts";
import { TurnUsageBadge } from "./TurnUsageBadge.tsx";
import { describeUnknownError } from "../../../../shared/errors.ts";
import { insidePath, workspaceTargetPath } from "../../../../shared/panelPaths.ts";
import { useWorkspaceValue } from "../../ui/bindings/workspaceView.ts";
import { useConversation, useSessionValue } from "../../ui/bindings/conversationView.ts";
import { useProject } from "../../ui/bindings/projectView.tsx";
import { isPrivateWorkspace } from "../../workspace/knownPaths.ts";
import { ConversationDocumentContext } from "./documentView.ts";
import { MessageAttachments } from "./MessageAttachments.tsx";
import { memo, useCallback, useContext, useMemo, useState } from "react";
import { useStreamingItem } from "./useStreamingItem.ts";
/**
 * 助手消息：Markdown 渲染 + 整条复制（复制 Markdown 源文本）。
 * 流式时正文经 MarkdownView 以 streaming 解析（remend 补全未闭合 markdown），
 * 行内无「生成中」指示元素（对齐 ZCode：ConversationRowView 经 MessageResponse
 * 直接流式，无该残留）。
 */
import { CopyButton } from "../../../../shared/ui/CopyButton.tsx";
import { CopyIcon, ForkArrowIcon } from "../../../../shared/ui/icons.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import {
  SessionForkDialog,
  sessionForkLabel,
  type SessionForkSelection,
} from "../../ui/SessionForkDialog.tsx";
import { formatClock } from "./clock.ts";
import { MarkdownView } from "../../../../shared/ui/MarkdownView.tsx";

/** 忙闲切换只更新可见的分支按钮，历史回复无需重新渲染或遍历会话列表。 */
function ReplyForkAction({
  item,
  target,
}: {
  readonly item: AssistantMessageItem;
  readonly target: SessionForkSelection["target"];
}) {
  const session = useConversation()?.session;
  // 私有工作区不在项目列表里，分出去的会话没有地方能找到。
  const isPrivate = useWorkspaceValue((state) =>
    isPrivateWorkspace(state, target.workspacePath),
  );
  const status = useSessionValue((state) => {
    if (isPrivate || !state.isBound || !state.supportsFork) return null;
    const canFork = replyForkPoint(state, item) !== undefined;
    if (!canFork && !(state.supportsForkCursor && state.requiresReplyCursor))
      return null;
    if (state.isAgentRunning || state.isAwaitingUser) return "busy";
    return canFork ? "ready" : "missing";
  });
  const [confirmFork, setConfirmFork] = useState<SessionForkSelection | null>(
    null,
  );
  return (
    <>
      {status && (
        <IconButton
          aria-label={sessionForkLabel}
          data-hint={
            status === "busy"
              ? "会话运行中，结束后可分支"
              : status === "missing"
                ? "无法定位已完成的回复，请刷新历史后重试"
                : sessionForkLabel
          }
          disabled={status !== "ready"}
          iconSize="compact"
          onClick={() => {
            const title = session
              ?.getState()
              .sessions.find((entry) => entry.id === target.sessionId)?.title;
            setConfirmFork({ target, title: title ?? "", replyId: item.id });
          }}
        >
          <ForkArrowIcon className="ui-icon-15" />
        </IconButton>
      )}
      {confirmFork && (
        <SessionForkDialog
          {...confirmFork}
          onClose={() => setConfirmFork(null)}
        />
      )}
    </>
  );
}

function AssistantMessageBase({
  item: layoutItem,
  showActions = true,
  usage,
}: {
  readonly item: AssistantMessageItem;
  /** 动作行（复制 + 落笔时间）只属于轮次最终回答。 */
  readonly showActions?: boolean;
  readonly usage?: UsageBadgeData | null;
}) {
  const item = useStreamingItem(layoutItem);
  const { assetUrl, fileReferences, openPath, canOpenUrl, createReferenceInspector } = useContext(ConversationDocumentContext) ?? {};
  const project = useWorkspaceValue((state) => state.activePath);
  const workspace = useProject()?.projects.workspace;
  const foreground = useConversation()?.session;
  const sessionId = useSessionValue((state) => state.activeSessionId ?? state.openingSessionId);
  const agentKey = useSessionValue((state) => state.agentKey);
  const workingDirectory = useSessionValue((state) => state.workingDirectory);
  const [fileError, setFileError] = useState<string | null>(null);
  const onOpenFile = useCallback(async (path: string, line?: number, anchor?: HTMLElement) => {
    if (!project || !openPath) return;
    const isCurrent = () => {
      const state = foreground?.getState();
      return workspace?.getState().activePath === project &&
        state?.agentKey === agentKey &&
        (state?.activeSessionId ?? state?.openingSessionId ?? null) === sessionId &&
        state?.workingDirectory === workingDirectory;
    };
    if (!isCurrent()) return;
    setFileError(null);
    try {
      const targetPath = workspaceTargetPath(project, path) ?? path;
      const root = workingDirectory && insidePath(workingDirectory, targetPath) ? workingDirectory : undefined;
      await openPath(project, path, line, isCurrent, { root, anchor });
    } catch (error) {
      if (isCurrent()) setFileError(describeUnknownError(error));
      throw error;
    }
  }, [agentKey, foreground, openPath, project, sessionId, workingDirectory, workspace]);
  const replyFiles = useMemo(() => {
    const verify = project && createReferenceInspector?.(project, workingDirectory);
    return {
      root: workingDirectory,
      canOpenUrl,
      preview: fileReferences?.preview,
      verify: verify ? (_root: string, path: string, signal: AbortSignal) => verify(path, signal) : undefined,
      open: openPath ? onOpenFile : undefined,
    };
  }, [project, workingDirectory, canOpenUrl, fileReferences, createReferenceInspector, openPath, onOpenFile]);
  return (
    // group：复制按钮随卡片 hover 浮现，不再常驻制造噪音
    <div
      className="group flex flex-col items-start gap-1"
      data-item-kind="assistant"
      data-item-id={item.id}
      data-hint={formatClock(item.createdAt) ?? undefined}
    >
      <div className="w-full py-2">
        <div data-reply-text="">
          <MarkdownView
            text={item.text}
            streaming={item.isStreaming}
            canUseCodeRenderers
            fileRoot={project ?? undefined}
            replyFiles={replyFiles}
            onOpenExternal={openPath ? onOpenFile : undefined}
            assetUrl={assetUrl}
          />
        </div>
        <MessageAttachments blocks={item.attachments} />
        {fileError && (
          <p role="alert" className="mt-2 text-xs text-danger-ink">
            {fileError}
          </p>
        )}
      </div>
      {showActions && (
        <div className="flex flex-wrap items-center gap-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 group-hover/assistant-turn:opacity-100 [@media(hover:none)]:opacity-100">
          <CopyButton
            getText={() => item.text}
            label="复制消息"
            iconOnly
            size="md"
            tone="muted"
            icon={<CopyIcon className="ui-icon-15" strokeWidth={1.8} />}
          />
          {project && agentKey && sessionId && !layoutItem.isStreaming && (
            <ReplyForkAction
              item={layoutItem}
              target={{ workspacePath: project, agentKey, sessionId }}
            />
          )}
          {usage !== undefined && <TurnUsageBadge usage={usage} />}
          {(() => {
            const clock = formatClock(item.createdAt, false);
            return clock !== null ? (
              <time
                dateTime={item.createdAt}
                className="text-ui-sm leading-none tabular-nums whitespace-nowrap text-ink-mute"
              >
                {clock}
              </time>
            ) : null;
          })()}
        </div>
      )}
    </div>
  );
}

/** memo：item 引用不变则整树跳过（流式分片只改最后一条的引用）。 */
export const AssistantMessage = memo(AssistantMessageBase);
