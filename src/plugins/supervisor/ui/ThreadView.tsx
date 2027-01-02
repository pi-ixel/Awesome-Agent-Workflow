/**
 * 中间的对话：和 Supervisor、和每个 Bot 各有一段主对话，每件事各一段。
 * 用的是应用的主会话视图，过程、模型、提问、授权都和项目会话一样。
 */
import {
  createElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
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
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TitleBar } from "../../../shared/ui/TitleBar.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { hasTool, mainBot, type Bot } from "../bots/model.ts";
import { isPendingPermissionForThread } from "../ledger/ledger.ts";
import { isAsked } from "../matters/asks.ts";
import { isOpen, isUpward, projectOf, type Matter } from "../matters/model.ts";
import { isCreateThread, mainThread } from "../threads/threads.ts";
import { AskLine, SessionAction, useAskText, useLatestTalk } from "./Asks.tsx";
import { BotHeader } from "./bots/BotHeader.tsx";
import { BotIntro } from "./bots/BotIntro.tsx";
import { BreachNotes } from "./bots/BreachNotes.tsx";
import { ConfigNotes } from "./bots/ConfigNotes.tsx";
import { TrialCare, TrialNote } from "./bots/TrialCare.tsx";
import { CreateOpening } from "./create/Opening.tsx";
import { PlanCard } from "./create/PlanCard.tsx";
import { PlanRecord } from "./create/PlanRecord.tsx";
import { BotFace } from "./fox/BotFace.tsx";
import { resolveMatterDockPose } from "./fox/pose.ts";
import { SupervisorComposerFox } from "./fox/SupervisorComposerFox.tsx";
import { PendingPermissions } from "./LedgerView.tsx";
import { progressPanel } from "./place.ts";
import { Reconnect } from "./Reconnect.tsx";
import { WorkDoing } from "./WorkDoing.tsx";
import {
  iconClass,
  MatterReferences,
  useMatterStatus,
  withName,
} from "./parts.tsx";
import {
  useBot,
  useGo,
  useHasBots,
  useInboxSummary,
  useIsFocused,
  useIsThinking,
  useProjects,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";
import {
  EarlierSegments,
  insertsIn,
  MatterOrigin,
  Transcript,
} from "./Transcript.tsx";

const EMPTY_DRAFT_PROMPTS: readonly [] = [];

const renewEntry = (onSelect: () => void): ContextMenuEntry => ({
  id: "renew",
  label: "开始新的一段",
  description: "前面的还能看，它也记得要点",
  icon: <MessageCirclePlusIcon className="ui-icon-16" />,
  onSelect,
});

const approvalNoteOf = ({ id, name }: Bot) =>
  `${withName("", name, "记事项")}、${id === mainBot ? "给执行会话派活和发消息、改看板和定时任务" : "交回结果、改定时任务"}，用的是应用自己的工具，不会逐次问你；看你已有的项目、往自己的目录里写稿子也不问。做过什么在设置的「运行记录」里能看到。它自己动手改项目里的文件、运行命令，还是每次问你。`;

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
  const {
    view,
    threads,
    matters,
    actions,
    chat,
    conversationView,
    home,
    place,
    plans,
    slash,
  } = useSupervisor();
  const run = useRun();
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
  const { View, Pending } =
    useRegisteredSnapshot(conversationView, (state) => state) ?? {};
  const waiting = useStore(chat.store, (state) => state.outbox[threadId]);
  // 输入法拼到一半时不换，拼完再换。
  const [isComposing, setComposing] = useState(false);
  const isLive = isShown && View !== undefined && !isComposing;
  const caret = useRef<{ readonly start: number; readonly end: number }>(null);
  const rememberCaret = useCallback((at: typeof caret.current) => {
    caret.current = at;
  }, []);
  const body = useRef<HTMLDivElement>(null);
  // 换成会话视图后，光标还在原来的地方。
  useEffect(() => {
    const at = caret.current;
    if (!isLive || !at) return;
    caret.current = null;
    const frame = requestAnimationFrame(() => {
      const input = body.current?.querySelector<HTMLTextAreaElement>(
        "[data-chat-input] textarea",
      );
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(at.start, at.end);
    });
    return () => cancelAnimationFrame(frame);
  }, [isLive]);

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

  const made = useStore(plans.store, (state) => state.made);
  /** 在这段对话里建成的 Bot，留在当时的位置。 */
  const inserts = useMemo(
    () =>
      made
        .filter((plan) => plan.threadId === threadId)
        .map((plan) => ({
          id: plan.botId ?? "",
          at: plan.at,
          node: <PlanRecord plan={plan} />,
        })),
    [made, threadId],
  );
  const segments = (thread?.segments ?? []).filter(
    ({ hasTalked }) => hasTalked,
  );
  const current = thread?.segments.at(-1);
  const earlier = segments.filter((segment) => segment !== current);
  const error = openError || showError;
  const isMain = threadId === mainThread;
  const bot = useBot(matter ? matter.owner : (thread?.owner ?? threadId));
  /** 专门新建 Bot 的对话。 */
  const isCreating = isCreateThread(threadId);
  const hasPlan = useStore(
    plans.store,
    (state) => state.plans[threadId]?.status === "open",
  );
  const placeholder = !isCreating
    ? withName("对", bot.name, "说")
    : hasPlan
      ? "整体上有什么想说的"
      : "想到什么说什么";
  /** 某个 Bot 的主对话。 */
  const isBotChat = !isMain && bot.id === threadId;
  const workspacePath = home();
  const { project, projects } = useStore(place.store);
  const extension = useStore(slash, (state) => state.extension);
  const hasWorks = bot.id === mainBot || hasTool(bot, "works");
  const isMatter = matter !== undefined;
  // 事项列它牵涉到的几个项目，别的对话只列右侧边栏看的那个。
  const conversationFiles = useMemo(
    () =>
      project
        ? {
            projects: isMatter
              ? [project, ...projects.filter((path) => path !== project)]
              : [project],
            projectFor: place.projectFor,
            show: place.show,
          }
        : undefined,
    [place, project, projects, isMatter],
  );
  // 伏案的是 Supervisor，Bot 自己那几份不画它。
  const isOwn = matter !== undefined && matter.owner === undefined;
  const composerDecoration = useMemo(
    () => (matter && isOwn ? <MatterComposerFox matter={matter} /> : null),
    [matter, isOwn],
  );
  const origin = matter && <MatterOrigin matter={matter} seed={thread?.seed} />;
  // 现在这段的前面接什么：换过一段的接以前的，事项的第一段接当时怎么谈的。
  const lead =
    earlier.length && current ? (
      <EarlierSegments
        earlier={earlier}
        current={current}
        origin={origin}
        inserts={inserts}
      />
    ) : (
      origin
    );
  const isNew = !earlier.length && !current?.hasTalked;
  const tail = matter ? (
    <MatterTail matter={matter} bot={bot} />
  ) : isNew && isMain ? (
    <MainEmpty bot={bot} />
  ) : isNew && isBotChat ? (
    <BotIntro bot={bot} />
  ) : isNew && isCreating ? (
    <CreateOpening />
  ) : (
    <div className="flex flex-col items-start gap-3 empty:hidden">
      <PlanCard threadId={threadId} />
      <ConfigNotes threadId={threadId} ownerId={bot.id} />
      <BreachNotes threadId={threadId} />
      {isBotChat && <TrialCare bot={bot} />}
    </div>
  );
  const canRenew = isShown && current?.hasTalked === true;
  return (
    <section
      aria-label={
        isMain
          ? "首页"
          : (matter?.title ?? (isBotChat ? bot.name : thread?.title) ?? "对话")
      }
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {matter ? (
        <MatterHeader
          matter={matter}
          bot={bot}
          canRenew={current?.hasTalked === true}
        />
      ) : isBotChat ? (
        <BotHeader
          bot={bot}
          tab="chat"
          entries={
            canRenew
              ? [renewEntry(() => void run(threads.renew(threadId)))]
              : []
          }
        />
      ) : isCreating ? (
        <CreateHeader hasTalked={current?.hasTalked === true} />
      ) : (
        <TitleBar>
          <Title>{isMain ? bot.name : (thread?.title ?? "")}</Title>
          <Menu threadId={threadId} canRenew={canRenew} isMain={isMain} />
          <Reconnect />
          <Spacer />
          {isMain && <InboxJump />}
        </TitleBar>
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
        {isLive && workspacePath ? (
          <div ref={body} className="relative flex min-h-0 flex-1 flex-col">
            {/* 会话视图由项目插件注入，引用稳定，不是渲染时新建的组件。 */}
            {createElement(View, {
              workspacePath,
              extension: hasWorks ? extension : null,
              files: conversationFiles,
              draftPrompts: EMPTY_DRAFT_PROMPTS,
              approvalNote: approvalNoteOf(bot),
              isPlain: true,
              draftOwner: threadId,
              placeholder,
              ...(lead ? { lead } : {}),
              ...(tail ? { tail } : {}),
              inserts: current ? insertsIn(inserts, current, [current]) : [],
              composerDecoration,
            })}
          </div>
        ) : (
          isLoaded &&
          workspacePath &&
          Pending && (
            <Pending
              workspacePath={workspacePath}
              draftOwner={threadId}
              placeholder={placeholder}
              composerDecoration={composerDecoration}
              hasHistory={current?.hasTalked === true}
              onCaret={rememberCaret}
              status={!error && <Connecting />}
              onSend={(text) => chat.sendSoon(threadId, text)}
              onComposing={setComposing}
            >
              {isNew && !waiting?.length ? (
                isMain ? (
                  <MainEmpty bot={bot} isPending />
                ) : isBotChat ? (
                  <BotIntro bot={bot} isPending />
                ) : isCreating ? (
                  <CreateOpening isPending />
                ) : (
                  lead
                )
              ) : (
                <Transcript
                  lead={earlier.length ? undefined : lead}
                  segments={current?.hasTalked ? [current] : segments.slice(-1)}
                  inserts={inserts}
                  waiting={waiting ?? []}
                />
              )}
              {error && (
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
              )}
            </Pending>
          )
        )}
      </MatterReferences>
    </section>
  );
}

const connectingDelayMs = 800;
/** 多数时候马上就好，不提；慢了才在输入框角上说一声。 */
function Connecting() {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), connectingDelayMs);
    return () => clearTimeout(timer);
  }, []);
  return (
    isSlow && (
      <span
        role="status"
        className="chip-in flex items-center gap-1.5 text-ui-sm text-ink-mute"
      >
        <Spinner className="ui-icon-12 shrink-0" />
        正在连接 Agent，可以先发消息
      </span>
    )
  );
}

/** 新建 Bot 的对话：能放下这个另建一个，关掉回到 Bot 列表。 */
function CreateHeader({ hasTalked }: { readonly hasTalked: boolean }) {
  const { creation } = useSupervisor();
  const run = useRun();
  const go = useGo();
  return (
    <TitleBar>
      <Title>新建 Bot</Title>
      <Reconnect />
      <Spacer />
      {hasTalked && (
        <IconButton
          iconSize="compact"
          aria-label="另建一个"
          data-hint="放下这个，另建一个"
          className={iconClass}
          onClick={() => void run(creation.begin())}
        >
          <MessageCirclePlusIcon className="ui-icon-16" />
        </IconButton>
      )}
      <IconButton
        iconSize="compact"
        aria-label="关闭"
        data-hint="关闭，谈过的会留着"
        className={iconClass}
        onClick={() => go.settings(mainBot, "team")}
      >
        <XIcon className="ui-icon-16" />
      </IconButton>
    </TitleBar>
  );
}

/** 标题栏右边的几样靠右。 */
const Spacer = () => <span className="min-w-0 flex-1" />;

/** 标题默认会折行，省略号要加在里面一层才有。 */
const Title = ({ children }: { readonly children: string }) => (
  <h2 className="min-w-0 text-ui-base font-semibold text-ink">
    <span className="block truncate">{children}</span>
  </h2>
);

function MatterHeader({
  matter,
  bot,
  canRenew,
}: {
  readonly matter: Matter;
  /** 归谁管。 */
  readonly bot: Bot;
  readonly canRenew: boolean;
}) {
  const { actions, place, matters, openMatter } = useSupervisor();
  const run = useRun();
  const go = useGo();
  const projects = useProjects();
  const hasBots = useHasBots();
  const isPanelOpen = useStore(place.store, ({ tab }) => tab === progressPanel);
  const [isRenaming, setRenaming] = useState(false);
  const project = projectOf(matter);
  const parentId = matter.parent?.matterId;
  const parent = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === parentId),
  );
  return (
    <TitleBar>
      {/* 是别的事里的一份时写那件事，点了回去；否则写在哪个项目。 */}
      {parent ? (
        <NavigationRow
          layout="compound"
          data-hint="打开这件事"
          className="max-w-60 min-w-0 flex-initial! shrink-3 text-ui-base text-ink-mute hover:text-ink"
          onClick={() => openMatter(parent.id)}
        >
          <span className="truncate">{parent.title}</span>
        </NavigationRow>
      ) : (
        project && (
          <span className="max-w-40 min-w-0 shrink-3 truncate text-ui-base text-ink-mute">
            {projects.name(project)}
          </span>
        )
      )}
      {(parent ?? project) && (
        <span className="shrink-0 text-ink-ghost">/</span>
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
      <Menu
        threadId={matter.id}
        matter={matter}
        canRenew={canRenew}
        onRename={() => setRenaming(true)}
      />
      <Reconnect />
      {!isPanelOpen && !isRenaming && matter.goal !== matter.title ? (
        <span
          className="ml-1 min-w-0 flex-1 basis-0 truncate text-ui-caption text-ink-mute"
          data-hint={matter.goal}
        >
          {matter.goal}
        </span>
      ) : (
        <Spacer />
      )}
      {hasBots && (
        <NavigationRow
          layout="compound"
          aria-label={`负责人 ${bot.name}`}
          data-hint={withName("", bot.name, "在办，点了和它说话")}
          className="flex-none! items-center gap-1.5 rounded-pill! py-0.5 pr-2 pl-0.5 text-ui-base text-ink-soft hover:bg-surface-hover hover:text-ink"
          onClick={() => go.thread(bot.id)}
        >
          <BotFace look={bot.look} size="small" />
          {bot.name}
        </NavigationRow>
      )}
      <ProgressChip matter={matter} />
    </TitleBar>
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
  const { place } = useSupervisor();
  // 右边正在看别的标签时，点了换成进展。
  const isPanelOpen = useStore(place.store, ({ tab }) => tab === progressPanel);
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
      onClick={place.toggleProgress}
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
        ? [renewEntry(() => void run(threads.renew(threadId)))]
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
function MatterTail({
  matter,
  bot,
}: {
  readonly matter: Matter;
  /** 归谁管。 */
  readonly bot: Bot;
}) {
  const { reply, isRunning } = useLatestTalk();
  const text = useAskText(matter);
  const { waiting } = matter;
  // 等的是交代它的一方时，不问用户。
  const isAsking =
    waiting !== undefined &&
    !isUpward(waiting.kind) &&
    !waiting.isHeard &&
    !isRunning;
  return (
    <div className="supervisor-matter-tail flex flex-col items-start gap-3 empty:hidden">
      <ConfigNotes threadId={matter.id} ownerId={bot.id} />
      <BreachNotes threadId={matter.id} />
      {isAsking && !isAsked(reply, text) && (
        <AskLine matter={matter} currentId={matter.id} />
      )}
      {isAsking && waiting.kind === "review" && <TrialNote bot={bot} />}
      {isAsking && <SessionAction matter={matter} />}
      {!isRunning && !isAsking && isOpen(matter) && (
        <WorkDoing matter={matter} />
      )}
      <PendingPermissions threadId={matter.id} />
    </div>
  );
}

/** 侧栏收起时看不到汇报箱的数量，在顶栏补一个入口。 */
function InboxJump() {
  const { view, navigation } = useSupervisor();
  const isCollapsed = useStore(navigation, (state) => state.sidebarCollapsed);
  const { total, actionCount } = useInboxSummary();
  if (!total || !isCollapsed) return null;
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
function MainEmpty({
  bot,
  isPending = false,
}: {
  readonly bot: Bot;
  /** 会话还没接上，应用的当前会话还是别的。 */
  readonly isPending?: boolean;
}) {
  const { chat } = useSupervisor();
  const { hasTalked } = useLatestTalk();
  const quickActions = useStore(chat.store, (state) => state.quickActions);
  if (hasTalked && !isPending) return null;
  return (
    <div className="my-auto flex flex-col items-center gap-5 pt-12 pb-10 text-center">
      <BotFace look={bot.look} size="hero" />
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
