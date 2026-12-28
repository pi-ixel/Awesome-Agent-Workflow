/**
 * 中间的对话：首页是和 Supervisor 的主对话，每件事各有一段。
 * 用的是应用的主会话视图，过程、模型、提问、授权都和项目会话一样。
 */
import {
  createElement,
  memo,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { Callout } from "../../../shared/ui/Callout.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ActionButton,
  Spinner,
  StatusDot,
} from "../../../shared/ui/controls.tsx";
import {
  BanIcon,
  CheckIcon,
  EllipsisIcon,
  FlagIcon,
  KanbanIcon,
  MessageCirclePlusIcon,
  PencilIcon,
  RefreshIcon,
  SparklesIcon,
} from "../../../shared/ui/icons.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { isPendingPermissionForThread } from "../ledger/ledger.ts";
import { isAsked } from "../matters/asks.ts";
import { isOpen, projectOf, type Matter } from "../matters/model.ts";
import { mainThread } from "../threads/threads.ts";
import { AskLine, SessionAction, useAskText, useLatestTalk } from "./Asks.tsx";
import { resolveMatterDockPose } from "./fox/pose.ts";
import { SupervisorComposerFox } from "./fox/SupervisorComposerFox.tsx";
import { SupervisorPortrait } from "./fox/SupervisorPortrait.tsx";
import { PendingPermissions } from "./LedgerView.tsx";
import { iconClass, MatterReferences, useMatterStatus } from "./parts.tsx";
import {
  useInboxSummary,
  useIsFocused,
  useIsThinking,
  useProjects,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";
import { EarlierSegments, MatterOrigin, Transcript } from "./Transcript.tsx";

const EMPTY_DRAFT_PROMPTS: readonly [] = [];

const approvalNote =
  "Supervisor 记事项、给执行会话派活和发消息、改看板和定时任务，用的是应用自己的工具，不会逐次问你，做过什么在设置的「运行记录」里能看到。它自己动手改文件、运行命令，还是每次问你。";

/** 事项页输入框上方的伏案狐狸：仅在当前事项局部订阅提问、思考与待授权态，不牵连整个 ThreadView 重渲染。 */
const MatterComposerFox = memo(function MatterComposerFox({
  matter,
}: {
  readonly matter: Matter;
}) {
  const { threads, ledger } = useSupervisor();
  const isAsking = useStore(threads.store, ({ asking }) =>
    asking.includes(matter.id),
  );
  const isThinking = useIsThinking(matter.id);
  const hasPendingPermission = useStore(ledger.store, ({ permissions }) =>
    permissions.some((item) =>
      isPendingPermissionForThread(item, threads.threadOf, matter.id),
    ),
  );
  const pose = resolveMatterDockPose(
    matter,
    isAsking ? [matter.id] : [],
    isThinking,
    hasPendingPermission,
  );
  return <SupervisorComposerFox pose={pose} />;
});

export function ThreadView() {
  const { view, threads, matters, actions, chat, conversationView, home } =
    useSupervisor();
  const threadId = useStore(view, (state) => state.threadId);
  const pageError = useStore(view, (state) => state.error);
  const thread = useStore(threads.store, (state) => state.threads[threadId]);
  const openError = useStore(threads.store, (state) => state.errors[threadId]);
  const isLoaded = useStore(threads.store, (state) => state.isLoaded);
  const isShown = useStore(
    chat.store,
    (state) => state.shown?.threadId === threadId,
  );
  const showError = useStore(chat.store, (state) => state.error);
  const matter = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === threadId),
  );
  const View = useRegisteredSnapshot(conversationView, (state) => state?.View);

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
  const error = openError || showError;
  const isMain = threadId === mainThread;
  const workspacePath = home();
  const composerDecoration = useMemo(
    () => (matter ? <MatterComposerFox matter={matter} /> : null),
    [matter],
  );
  const origin = matter && <MatterOrigin matter={matter} seed={thread?.seed} />;
  // 现在这段的前面接什么：换过一段的接以前的，事项的第一段接当时怎么谈的。
  const lead =
    earlier.length && current ? (
      <EarlierSegments earlier={earlier} current={current} origin={origin} />
    ) : (
      origin
    );
  const tail = isMain ? (
    !earlier.length && !current?.hasTalked ? (
      <MainEmpty />
    ) : undefined
  ) : (
    matter && <MatterTail matter={matter} />
  );
  return (
    <section
      aria-label={isMain ? "首页" : (matter?.title ?? thread?.title ?? "对话")}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base"
    >
      {matter ? (
        <MatterHeader matter={matter} canRenew={current?.hasTalked === true} />
      ) : (
        <Header
          menu={
            <div className="flex shrink-0 items-center gap-1.5">
              {isMain && <InboxJump />}
              <Menu
                threadId={threadId}
                canRenew={isShown && current?.hasTalked === true}
                isMain={isMain}
              />
            </div>
          }
        >
          <Title>{isMain ? "Supervisor" : (thread?.title ?? "")}</Title>
        </Header>
      )}
      {pageError && (
        <Callout
          tone="danger"
          title={pageError}
          className="mx-3 mt-3 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <MatterReferences currentId={threadId}>
        {isShown && workspacePath && View ? (
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* 会话视图由项目插件注入，引用稳定，不是渲染时新建的组件。 */}
            {createElement(View, {
              workspacePath,
              extension: null,
              draftPrompts: EMPTY_DRAFT_PROMPTS,
              approvalNote,
              isPlain: true,
              draftOwner: threadId,
              placeholder: "对 Supervisor 说",
              ...(lead ? { lead } : {}),
              ...(tail ? { tail } : {}),
              composerDecoration,
            })}
          </div>
        ) : (
          isLoaded && (
            <Transcript
              lead={earlier.length ? undefined : lead}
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
      </MatterReferences>
    </section>
  );
}

function Header({
  children,
  menu,
}: {
  readonly children: ReactNode;
  readonly menu: ReactNode;
}) {
  return (
    <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line py-1.5 pr-2 pl-5">
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {menu}
    </header>
  );
}

/** 标题默认会折行，省略号要加在里面一层才有。 */
const Title = ({ children }: { readonly children: string }) => (
  <h2 className="min-w-0 text-ui-base font-semibold text-ink">
    <span className="block truncate">{children}</span>
  </h2>
);

function MatterHeader({
  matter,
  canRenew,
}: {
  readonly matter: Matter;
  readonly canRenew: boolean;
}) {
  const { view, actions } = useSupervisor();
  const run = useRun();
  const projects = useProjects();
  const isPanelOpen = useStore(view, (state) => state.isPanelOpen);
  const [isRenaming, setRenaming] = useState(false);
  const project = projectOf(matter);
  return (
    <Header
      menu={
        <>
          <ProgressChip matter={matter} />
          <Menu
            threadId={matter.id}
            matter={matter}
            canRenew={canRenew}
            onRename={() => setRenaming(true)}
          />
        </>
      }
    >
      {project && (
        <>
          <span className="max-w-40 min-w-0 shrink-3 truncate text-ui-base text-ink-mute">
            {projects.name(project)}
          </span>
          <span className="shrink-0 text-ink-ghost">/</span>
        </>
      )}
      <FlagIcon className="ui-icon-14 shrink-0 text-ink-mute" />
      {isRenaming ? (
        <TitleInput
          title={matter.title}
          onSave={(title) =>
            void run(
              actions.changeTerms(matter.id, { title }, "user", "你改了名称"),
            )
          }
          onClose={() => setRenaming(false)}
        />
      ) : (
        <Title>{matter.title}</Title>
      )}
      {!isPanelOpen && !isRenaming && matter.goal !== matter.title && (
        <span
          className="ml-1 min-w-0 flex-1 basis-0 truncate text-ui-caption text-ink-mute"
          data-hint={matter.goal}
        >
          {matter.goal}
        </span>
      )}
    </Header>
  );
}

function TitleInput({
  title,
  onSave,
  onClose,
}: {
  readonly title: string;
  readonly onSave: (title: string) => void;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState(title);
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() && draft.trim() !== title) onSave(draft.trim());
        onClose();
      }}
    >
      <input
        autoFocus
        aria-label="名称"
        value={draft}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => event.currentTarget.form?.requestSubmit()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className={`${fieldSurfaceClass} min-h-7 w-full max-w-md px-2 text-ui-base font-semibold`}
      />
    </form>
  );
}

/** 做到几条；点开看进展。还没谈出标准时没有。 */
function ProgressChip({ matter }: { readonly matter: Matter }) {
  const { view } = useSupervisor();
  const isPanelOpen = useStore(view, (state) => state.isPanelOpen);
  const { part, count } = useMatterStatus(matter);
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      aria-label={count ? `进展 ${count}` : "进展"}
      aria-expanded={isPanelOpen}
      data-hint="进展"
      className={`shrink-0 tabular-nums ${isPanelOpen ? "bg-(--color-selected)" : ""}`}
      trailingIcon={
        count && (
          <span className="ml-1 block h-1.5 w-14 overflow-hidden rounded-pill bg-raised">
            <span
              className="block h-full rounded-pill bg-skill-reference-lilac/60"
              style={{ width: `${part * 100}%` }}
            />
          </span>
        )
      }
      onClick={() => view.setState({ isPanelOpen: !isPanelOpen })}
    >
      {count || "进展"}
    </ActionButton>
  );
}

function Menu({
  threadId,
  matter,
  isMain = false,
  canRenew,
  onRename,
}: {
  readonly threadId: string;
  readonly matter?: Matter;
  readonly isMain?: boolean;
  readonly canRenew: boolean;
  readonly onRename?: () => void;
}) {
  const { actions, threads, chat, board } = useSupervisor();
  const run = useRun();
  const { menu, open, dismiss } = useMenuController();
  const quickActions = useStore(chat.store, (state) => state.quickActions);
  const taskId = matter?.taskId ?? null;
  const hasTask = useStore(board.tasks, (tasks) =>
    tasks.some(({ id }) => id === taskId),
  );
  const entries = useMemo<readonly ContextMenuEntry[]>(() => {
    const finish = (outcome: "completed" | "dropped") => () =>
      void run(actions.finish(threadId, outcome, "", "user"));
    return [
      ...(matter && isOpen(matter)
        ? [
            ...(matter.approved
              ? [
                  {
                    id: "finish",
                    label: "标为完成",
                    icon: <CheckIcon className="ui-icon-16" />,
                    onSelect: finish("completed"),
                  },
                ]
              : []),
            {
              id: "drop",
              label: "取消事项",
              icon: <BanIcon className="ui-icon-16" />,
              onSelect: finish("dropped"),
            },
            { type: "separator" as const },
          ]
        : []),
      ...(matter && !isOpen(matter)
        ? [
            {
              id: "reopen",
              label: "重新打开",
              icon: <RefreshIcon className="ui-icon-16" />,
              onSelect: () => void run(actions.reopen(threadId)),
            },
          ]
        : []),
      ...(matter && isOpen(matter) && onRename
        ? [
            {
              id: "rename",
              label: "重命名",
              icon: <PencilIcon className="ui-icon-16" />,
              onSelect: onRename,
            },
          ]
        : []),
      ...(taskId && hasTask
        ? [
            {
              id: "task",
              label: "打开看板待办",
              icon: <KanbanIcon className="ui-icon-16" />,
              onSelect: () => board.openTask(taskId),
            },
          ]
        : []),
      ...(isMain
        ? quickActions.map(({ id, label, prompt }) => ({
            id: `quick-${id}`,
            label,
            icon: <SparklesIcon className="ui-icon-16" />,
            onSelect: () => {
              chat.fill(prompt);
            },
          }))
        : []),
      ...(isMain && quickActions.length && canRenew
        ? [{ type: "separator" as const }]
        : []),
      ...(canRenew
        ? [
            {
              id: "renew",
              label: "开始新的一段",
              description: "前面的还能看，它也记得要点",
              icon: <MessageCirclePlusIcon className="ui-icon-16" />,
              onSelect: () => void run(threads.renew(threadId)),
            },
          ]
        : []),
    ];
  }, [
    actions,
    threads,
    chat,
    board,
    run,
    threadId,
    matter,
    onRename,
    taskId,
    hasTask,
    isMain,
    quickActions,
    canRenew,
  ]);
  if (!entries.length) return null;
  return (
    <>
      <IconButton
        iconSize="compact"
        aria-label="更多"
        data-hint="更多"
        aria-expanded={menu !== null && !menu.closing}
        className={iconClass}
        onClick={(event) =>
          open("more", "更多", entries, { trigger: event.currentTarget })
        }
      >
        <EllipsisIcon className="ui-icon-16" />
      </IconButton>
      {menu && (
        <ContextMenu
          key={menu.instance}
          entries={menu.entries}
          placement={menu.placement}
          label={menu.label}
          closing={menu.closing}
          onDismiss={dismiss}
          {...(menu.trigger ? { trigger: menu.trigger } : {})}
        />
      )}
    </>
  );
}

/**
 * 事项的对话最后：在等他定、而它最后那句还没说到的，摆出来；授权也在这里处理。
 * 底下留出输入框上狐狸的高度，不让它挡住最后一行。
 */
function MatterTail({ matter }: { readonly matter: Matter }) {
  const { reply, isRunning } = useLatestTalk();
  const text = useAskText(matter);
  const { waiting } = matter;
  const isAsking = waiting !== undefined && !waiting.isHeard && !isRunning;
  return (
    <div className="supervisor-matter-tail flex flex-col items-start gap-3 empty:hidden">
      {isAsking && !isAsked(reply, text) && (
        <AskLine matter={matter} currentId={matter.id} />
      )}
      {isAsking && <SessionAction matter={matter} />}
      <PendingPermissions threadId={matter.id} />
    </div>
  );
}

/** 主对话页顶栏里的轻量入口：有待处理项时可一键切去汇报箱，不侵入消息流。 */
function InboxJump() {
  const { view } = useSupervisor();
  const { total, actionCount } = useInboxSummary();
  if (!total) return null;
  return (
    <ActionButton
      tone="secondary"
      size="compact"
      leadingIcon={<StatusDot tone={actionCount > 0 ? "warn" : "info"} />}
      onClick={() =>
        view.setState({ page: "inbox", error: "", recordsOf: null })
      }
    >
      汇报箱 {total}
    </ActionButton>
  );
}

/** 第一次进入主对话、还没有任何消息时的简洁欢迎与快捷指令。 */
function MainEmpty() {
  const { chat } = useSupervisor();
  const { hasTalked } = useLatestTalk();
  const quickActions = useStore(chat.store, (state) => state.quickActions);
  if (hasTalked) return null;
  return (
    <div className="my-auto flex flex-col items-center gap-5 pt-12 pb-10 text-center">
      <SupervisorPortrait pose="ready" size="hero" />
      <div className="flex w-full max-w-2xl flex-col items-center gap-4 text-ui-xl leading-loose text-balance text-ink *:max-w-full">
        <p>想做什么，说一声就行。</p>
        {quickActions.length > 0 && (
          <div className="flex flex-wrap justify-center gap-2">
            {quickActions.map(({ id, label, prompt }) => (
              <ActionButton
                key={id}
                tone="secondary"
                size="compact"
                data-hint="填进输入框"
                onClick={() => chat.fill(prompt)}
              >
                {label}
              </ActionButton>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
