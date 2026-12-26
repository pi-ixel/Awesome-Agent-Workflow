/**
 * 中间的对话：主对话或一个事项的对话，用的是应用的主会话视图，
 * 提问、授权、工具卡片和项目会话一样。
 */
import { createElement, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import {
  ArrowLeftIcon,
  ClockIcon,
  MessageCirclePlusIcon,
  PanelRightOpenIcon,
  SparklesIcon,
} from "../../../shared/ui/icons.tsx";
import { mainThread } from "../threads/threads.ts";
import { iconClass, MatterMark } from "./parts.tsx";
import { useIsFocused, useRun, useSupervisor } from "./supervisorHooks.ts";
import { MatterOrigin, PreviousSegment, Transcript } from "./Transcript.tsx";

const approvalNote =
  "Supervisor 记事项、给执行会话派活和发消息、改看板和定时任务，用的是应用自己的工具，不会逐次问你，做过什么在「记录」里能看到。它自己动手改文件、运行命令，还是每次问你。";

export function ThreadView() {
  const { view, threads, matters, actions, chat, conversationView, home } =
    useSupervisor();
  const run = useRun();
  const { threadId, isPanelOpen, error: pageError } = useStore(view);
  const thread = useStore(threads.store, (state) => state.threads[threadId]);
  const openError = useStore(threads.store, (state) => state.errors[threadId]);
  const isLoaded = useStore(threads.store, (state) => state.isLoaded);
  const { shown, error: showError, quickActions } = useStore(chat.store);
  const matter = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === threadId),
  );
  const View = useRegisteredSnapshot(conversationView, (state) => state?.View);
  const [earlierOf, setEarlierOf] = useState<string | null>(null);
  const [isBarOpen, setBarOpen] = useState(false);
  const isEarlier = earlierOf === threadId;

  // 开着但应用不在前台，不算看过。
  const isFocused = useIsFocused();
  useEffect(() => {
    if (!isFocused) return;
    if (matter?.isUnseen) void actions.markSeen(matter.id);
    if (thread?.isUnread) threads.markRead(thread.id);
  }, [
    actions,
    threads,
    isFocused,
    matter?.isUnseen,
    matter?.id,
    thread?.isUnread,
    thread?.id,
  ]);

  const segments = (thread?.segments ?? []).filter(
    ({ hasTalked }) => hasTalked,
  );
  const current = thread?.segments.at(-1);
  const earlier = segments.filter((segment) => segment !== current);
  const previous = earlier.at(-1);
  const isShown = shown?.threadId === threadId;
  const error = openError || showError;
  const isMain = threadId === mainThread;
  const draftPrompts = useMemo(
    () => quickActions.map(({ label, prompt }) => ({ label, text: prompt })),
    [quickActions],
  );
  const workspacePath = home();
  // 现在这段的前面接什么：换过一段的接上一段，事项的第一段接当时怎么谈的。
  const lead =
    previous && current ? (
      <PreviousSegment previous={previous} current={current} />
    ) : matter ? (
      <MatterOrigin matter={matter} seed={thread?.seed} />
    ) : undefined;
  return (
    <section
      aria-label={
        isMain ? "主对话" : (matter?.title ?? thread?.title ?? "对话")
      }
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base"
    >
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        {isEarlier && (
          <IconButton
            iconSize="compact"
            aria-label="返回现在的对话"
            data-hint="返回现在的对话"
            className={iconClass}
            onClick={() => setEarlierOf(null)}
          >
            <ArrowLeftIcon className="ui-icon-14" />
          </IconButton>
        )}
        <h2 className="min-w-0 truncate text-ui-base font-medium text-ink">
          {isEarlier
            ? "更早的对话"
            : isMain
              ? "主对话"
              : (matter?.title ?? thread?.title ?? "")}
        </h2>
        {!isEarlier && matter && <MatterMark matter={matter} />}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {!isEarlier && earlier.length > 0 && (
            <IconButton
              iconSize="compact"
              aria-label="更早的对话"
              data-hint={`更早的对话（${earlier.length} 段）`}
              className={iconClass}
              onClick={() => setEarlierOf(threadId)}
            >
              <ClockIcon className="ui-icon-14" />
            </IconButton>
          )}
          {!isEarlier && isMain && isShown && quickActions.length > 0 && (
            <IconButton
              iconSize="compact"
              aria-label="快捷指令"
              data-hint="快捷指令"
              aria-expanded={isBarOpen}
              className={iconClass}
              onClick={() => setBarOpen(!isBarOpen)}
            >
              <SparklesIcon className="ui-icon-14" />
            </IconButton>
          )}
          {!isEarlier && isShown && current?.hasTalked && (
            <IconButton
              iconSize="compact"
              aria-label="换一段新的接着聊"
              data-hint="换一段新的接着聊，前面的还能看，它也记得要点"
              className={iconClass}
              onClick={() => void run(threads.renew(threadId))}
            >
              <MessageCirclePlusIcon className="ui-icon-14" />
            </IconButton>
          )}
          {!isPanelOpen && (isMain || matter) && (
            <IconButton
              iconSize="compact"
              aria-label={isMain ? "展开简报" : "展开事项"}
              data-hint={isMain ? "展开简报" : "展开事项"}
              className={iconClass}
              onClick={() => view.setState({ isPanelOpen: true })}
            >
              <PanelRightOpenIcon className="ui-icon-14" />
            </IconButton>
          )}
        </div>
      </header>
      {!isEarlier && isMain && isShown && isBarOpen && (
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
      {pageError && (
        <Callout
          tone="danger"
          title={pageError}
          className="mx-3 mt-3 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      {isEarlier ? (
        <Transcript
          lead={matter && <MatterOrigin matter={matter} seed={thread?.seed} />}
          segments={earlier}
        />
      ) : isShown && workspacePath && View ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* 会话视图由项目插件注入，引用稳定，不是渲染时新建的组件。 */}
          {createElement(View, {
            workspacePath,
            extension: null,
            draftPrompts: isMain ? draftPrompts : [],
            approvalNote,
            ...(lead ? { lead } : {}),
          })}
        </div>
      ) : (
        isLoaded && (
          <Transcript
            lead={previous ? undefined : lead}
            segments={current?.hasTalked ? [current] : segments.slice(-1)}
            footer={
              error ? (
                <Callout
                  tone="danger"
                  title={error}
                  actions={
                    <ActionButton
                      tone="secondary"
                      size="compact"
                      onClick={() => void chat.retry()}
                    >
                      重试
                    </ActionButton>
                  }
                />
              ) : (
                <span
                  role="status"
                  className="flex items-center gap-2 text-ui-sm text-ink-mute"
                >
                  <Spinner className="ui-icon-14 shrink-0" />
                  正在接上…
                </span>
              )
            }
          />
        )
      )}
    </section>
  );
}
