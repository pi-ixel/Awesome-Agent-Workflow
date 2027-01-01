/** Supervisor 侧栏：最上面是它自己和汇报箱，接着是手下的 Bot，下面是所有事项，谁在办都列在一起。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { isRemoteProjectPath, pathKey } from "../../../shared/panelPaths.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import { TreeBranch } from "../../../shared/ui/TreeMotion.tsx";
import {
  TreeNodeGlyph,
  TreeSection,
  treeChildrenClass,
} from "../../../shared/ui/TreeSection.tsx";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { StatusDot } from "../../../shared/ui/controls.tsx";
import {
  BotIcon,
  ChevronUpIcon,
  CornerDownRightIcon,
  FolderGlyph,
  InboxIcon,
  PlusIcon,
  ProjectGlyph,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import { mainBot, type Bot } from "../bots/model.ts";
import {
  isOpen,
  listed,
  listedAs,
  projectOf,
  type Matter,
} from "../matters/model.ts";
import { mainThread } from "../threads/threads.ts";
import { BotMenu } from "./bots/BotMenu.tsx";
import { BotMark } from "./bots/BotStanding.tsx";
import { BotFace } from "./fox/BotFace.tsx";
import { isUnread } from "./notice.ts";
import { iconClass, ProgressRing, useMatterStatus } from "./parts.tsx";
import {
  timeText,
  useAsking,
  useBot,
  useGo,
  useHasBots,
  useInboxSummary,
  useProjects,
  useSupervisor,
  useWaitingPart,
} from "./supervisorHooks.ts";

/** 一个项目先列这么多件，和项目里的会话一样。 */
const shownRows = 5;
/** 还没定在哪个项目做的。 */
const loose = { key: "", name: "其他" } as const;
/** 收没收起和项目记在一起；默认收着。 */
const endedKey = "#ended";
/** 默认展开。 */
const teamKey = "#bots";
const mattersKey = "#matters";
/** 按负责人分组时的键，和项目路径分得开。 */
const ownerKey = (botId: string) => `@${botId}`;

export function SupervisorSidebar() {
  return (
    <section
      aria-label="Supervisor"
      className="flex min-h-0 flex-1 flex-col gap-2 px-2 pt-2.5 pb-2"
    >
      <div className="flex shrink-0 flex-col gap-1">
        <Self />
        <InboxEntry />
      </div>
      <Team />
      <Matters />
    </section>
  );
}

function Self() {
  const { view, threads } = useSupervisor();
  const go = useGo();
  const main = useBot(mainBot);
  const page = useStore(view, (state) => state.page);
  const threadId = useStore(view, (state) => state.threadId);
  const botId = useStore(view, (state) => state.botId);
  const isAsking = useStore(threads.store, ({ asking }) =>
    asking.includes(mainThread),
  );
  const hasReply = useStore(threads.store, (state) =>
    isUnread(state, mainThread),
  );
  const isCurrent = page === "chat" && threadId === mainThread;
  const news = isAsking ? "待授权" : hasReply ? "有新回复" : "";
  const isSettings =
    page === "records" || (page === "settings" && botId === mainBot);
  return (
    <div
      className={`flex shrink-0 items-center rounded-control pr-1 ${isCurrent ? "bg-linear-to-r from-skill-reference-lilac/15 to-(--color-selected) to-60%" : "hover:bg-surface-hover"}`}
    >
      <NavigationRow
        layout="compound"
        aria-current={isCurrent || undefined}
        className="min-h-12 items-center gap-2.5 px-2 text-ui-base font-semibold text-ink"
        onClick={() => go.thread(mainThread)}
      >
        <span className="relative shrink-0">
          <BotFace look={main.look} size="avatar" />
          {news && (
            <span
              role="status"
              aria-label={news}
              data-hint={news}
              className="absolute -top-0.5 -right-0.5 flex"
            >
              <StatusDot tone={isAsking ? "warn" : "info"} />
            </span>
          )}
        </span>
        <span className="min-w-0 truncate">{main.name}</span>
      </NavigationRow>
      <IconButton
        iconSize="compact"
        aria-label="设置"
        data-hint="设置"
        aria-current={(isSettings && "page") || undefined}
        className={`rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink ${isSettings ? "bg-(--color-selected) text-ink" : ""}`}
        onClick={() => go.settings(mainBot)}
      >
        <SettingsIcon className="ui-icon-16" />
      </IconButton>
    </div>
  );
}

/** 独立汇报箱入口：待拍板和定时汇报集中在这里，不挤占主对话。 */
function InboxEntry() {
  const { view } = useSupervisor();
  const go = useGo();
  const page = useStore(view, (state) => state.page);
  const { total, actionCount } = useInboxSummary();
  const isCurrent = page === "inbox";
  return (
    <NavigationRow
      aria-current={isCurrent ? "page" : undefined}
      className="gap-2.5 px-2.5 text-ui-base font-medium text-ink"
      onClick={go.inbox}
    >
      <InboxIcon className="ui-icon-16 shrink-0 text-ink-soft" />
      <span className="min-w-0 flex-1 truncate">汇报箱</span>
      {total > 0 && (
        <span
          aria-label={`${total} 项待处理`}
          className={`shrink-0 rounded-pill border px-1.5 py-0.5 text-2xs leading-none font-medium tabular-nums ${
            actionCount > 0
              ? "border-warn-line bg-warn-bg/60 text-warn-ink"
              : "border-line-strong bg-raised text-ink-soft"
          }`}
        >
          {total}
        </span>
      )}
    </NavigationRow>
  );
}

/** 手下的 Bot：能收起；悬停才有新建。一个都没有时不出现，去设置里建。 */
function Team() {
  const { view, bots } = useSupervisor();
  const go = useGo();
  const all = useStore(bots.store, (state) => state.bots);
  const isFolded = useStore(view, ({ folded }) => folded[teamKey] === true);
  const isWaiting = useBotWaiting();
  const others = all.filter(({ id }) => id !== mainBot);
  if (!others.length) return null;
  const isLit = others.some(({ id }) => isWaiting(id));
  return (
    <div className="max-h-2/5 shrink-0 overflow-y-auto">
      <TreeSection
        title="Bot"
        isExpanded={!isFolded}
        note={isFolded && isLit && <WaitingDot />}
        onToggle={() =>
          view.setState((state) => ({
            folded: { ...state.folded, [teamKey]: !isFolded },
          }))
        }
        action={
          <IconButton
            iconSize="compact"
            aria-label="新建 Bot"
            data-hint="新建 Bot"
            className={iconClass}
            onClick={go.create}
          >
            <PlusIcon className="ui-icon-14" />
          </IconButton>
        }
      >
        <ul className="flex flex-col gap-0.5">
          {others.map((bot) => (
            <TeamRow key={bot.id} bot={bot} />
          ))}
        </ul>
      </TreeSection>
    </div>
  );
}

/** 它自己的对话停下来等用户，或有不属于哪件事的许可申请；某件事在等的，亮在那件事上。 */
function useBotWaiting(): (botId: string) => boolean {
  const { matters, ledger, threads } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const asking = useAsking();
  return (botId) =>
    asking.includes(botId) ||
    permissions.some(({ status, bot, sessionId }) => {
      if (status !== "pending" || bot !== botId) return false;
      const threadId = sessionId && threads.threadOf(sessionId);
      return !items.some(({ id }) => id === threadId);
    });
}

function TeamRow({ bot }: { readonly bot: Bot }) {
  const { view, threads } = useSupervisor();
  const go = useGo();
  const hasReply = useStore(threads.store, (state) => isUnread(state, bot.id));
  const isCurrent = useStore(view, ({ page, threadId, botId }) =>
    page === "chat"
      ? threadId === bot.id
      : (page === "performance" || page === "settings") && botId === bot.id,
  );
  const isLit = useBotWaiting()(bot.id);
  const news = isLit ? "有事等你" : hasReply ? "有新回复" : "";
  return (
    <li
      className={`group/bot relative flex items-center rounded-control ${isCurrent ? "bg-(--color-selected)" : "hover:bg-surface-hover"}`}
    >
      <NavigationRow
        aria-current={isCurrent || undefined}
        data-hint={[bot.duty, news].filter(Boolean).join("\n")}
        className="min-w-0 flex-1 bg-transparent! pr-9 pl-2"
        onClick={() => go.thread(bot.id)}
      >
        <BotFace look={bot.look} size="tiny" isLit={isLit} />
        {/* 标记紧跟着名字，右边一直空着给更多操作，互不让位。 */}
        <span className="flex min-w-0 flex-1 items-center gap-1.5 *:flex-initial">
          <SidebarItemTitle>
            <span className={hasReply ? "font-semibold" : ""}>{bot.name}</span>
          </SidebarItemTitle>
          <BotMark bot={bot} isIcon />
        </span>
        {news && <span className="sr-only">{news}</span>}
      </NavigationRow>
      <BotMenu
        bot={bot}
        className="absolute right-1 opacity-0 transition-opacity group-hover/bot:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100"
      />
    </li>
  );
}

interface MatterGroup {
  readonly key: string;
  readonly name: string;
  /** 项目在另一台机器上。 */
  readonly isRemote?: boolean;
  /** 按负责人分组时，是谁的。 */
  readonly owner?: Bot;
  readonly list: readonly Matter[];
}

/** 先后和项目列表一样，不跟着进展跳来跳去；还没定项目的放最后。 */
function useProjectGroups(items: readonly Matter[]): readonly MatterGroup[] {
  const projects = useProjects();
  const groups = new Map<string, { path: string | null; list: Matter[] }>();
  for (const matter of items) {
    const path = projectOf(matter);
    const key = path === null ? loose.key : pathKey(path);
    const group = groups.get(key) ?? { path, list: [] };
    group.list.push(matter);
    groups.set(key, group);
  }
  const known = projects.order;
  const order = (key: string) =>
    key === loose.key
      ? known.length + 1
      : known.includes(key)
        ? known.indexOf(key)
        : known.length;
  return [...groups]
    .map(([key, { path, list }]) => ({
      key,
      name: path === null ? loose.name : projects.name(path),
      isRemote: path !== null && isRemoteProjectPath(path),
      list: list.sort((a, b) => b.createdAt - a.createdAt),
    }))
    .sort(
      (a, b) =>
        order(a.key) - order(b.key) || a.name.localeCompare(b.name, "zh-CN"),
    );
}

/** 先后和上面的 Bot 一样，Supervisor 在最前；手上没事的不列。 */
function useOwnerGroups(items: readonly Matter[]): readonly MatterGroup[] {
  const { bots } = useSupervisor();
  const all = useStore(bots.store, (state) => state.bots);
  const ownerOf = ({ owner }: Matter) =>
    all.some(({ id }) => id === owner) ? owner : mainBot;
  return all.flatMap((owner) => {
    const { id, name } = owner;
    const list = items
      .filter((matter) => ownerOf(matter) === id)
      .sort((a, b) => b.createdAt - a.createdAt);
    return list.length ? [{ key: ownerKey(id), name, owner, list }] : [];
  });
}

/** 按项目还是按负责人分组，点一下换。 */
function GroupingButton() {
  const { view } = useSupervisor();
  const isByOwner = useStore(view, ({ groupBy }) => groupBy === "owner");
  const label = isByOwner ? "按项目分组" : "按负责人分组";
  return (
    <IconButton
      iconSize="compact"
      aria-label={label}
      data-hint={label}
      className={iconClass}
      onClick={() =>
        view.setState({ groupBy: isByOwner ? "project" : "owner" })
      }
    >
      {isByOwner ? (
        <FolderGlyph isExpanded={false} className="ui-icon-14" />
      ) : (
        <BotIcon className="ui-icon-14" />
      )}
    </IconButton>
  );
}

function Matters() {
  const { view, matters } = useSupervisor();
  const all = useStore(matters.store, (state) => state.items);
  const items = useMemo(() => listed(all), [all]);
  const hasBots = useHasBots();
  const isByOwner =
    useStore(view, ({ groupBy }) => groupBy === "owner") && hasBots;
  const isLoaded = useStore(matters.store, (state) => state.isLoaded);
  const endedTotal = useStore(matters.store, (state) => state.endedTotal);
  const page = useStore(view, (state) => state.page);
  const threadId = useStore(view, (state) => state.threadId);
  const folded = useStore(view, (state) => state.folded);
  const waitingPart = useWaitingPart();
  const open = items.filter(isOpen);
  const byProject = useProjectGroups(open);
  const byOwner = useOwnerGroups(open);
  const groups = isByOwner ? byOwner : byProject;
  const isFolded = folded[mattersKey] === true;
  const ended = items
    .filter((matter) => !isOpen(matter))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const endedLoaded = all.filter((matter) => !isOpen(matter)).length;
  // 正看着的是交给 Bot 的一份时，停在它归的那件上。
  const viewed = all.find(({ id }) => page === "chat" && id === threadId);
  const currentId = viewed ? listedAs(viewed, all).id : "";
  const isWaiting = ({ list }: MatterGroup) =>
    list.some((matter) => waitingPart(matter) !== undefined);
  const holdsCurrent = ({ list }: MatterGroup) =>
    list.some(({ id }) => id === currentId);
  const fold = (key: string, isFolded: boolean) =>
    view.setState((state) => ({
      folded: { ...state.folded, [key]: isFolded },
    }));

  // 第一次见到的组：有事等用户就展开，没有就收着；之后照用户自己的来。
  const fresh = isLoaded
    ? groups.filter(({ key }) => folded[key] === undefined)
    : [];
  const freshKeys = fresh.map(({ key }) => key).join("\n");
  useEffect(() => {
    if (!fresh.length) return;
    view.setState((state) => ({
      folded: {
        ...Object.fromEntries(
          fresh.map((group) => [group.key, !isWaiting(group)]),
        ),
        ...state.folded,
      },
    }));
    // 只在出现没见过的组时定一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshKeys]);

  // 从别处打开一件事时，把它露出来；之后仍可以自己收起。
  const homeKey = ended.some(({ id }) => id === currentId)
    ? endedKey
    : groups.find(holdsCurrent)?.key;
  useEffect(() => {
    if (!currentId || homeKey === undefined) return;
    fold(homeKey, false);
    if (homeKey !== endedKey) fold(mattersKey, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, homeKey]);

  return (
    <nav
      aria-label="事项"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2"
    >
      {groups.length > 0 && (
        <TreeSection
          title="事项"
          isExpanded={!isFolded}
          onToggle={() => fold(mattersKey, !isFolded)}
          note={isFolded && groups.some(isWaiting) && <WaitingDot />}
          // 一个 Bot 都没有时都归 Supervisor，没什么可换的。
          action={hasBots && <GroupingButton />}
          isActionShown
        >
          <ul className="flex flex-col gap-0.5">
            {groups.map((group) => (
              <GroupNode
                key={group.key}
                group={group}
                isExpanded={folded[group.key] === false}
                isLit={isWaiting(group)}
                onToggle={() => fold(group.key, folded[group.key] === false)}
              >
                <Rows
                  list={group.list}
                  currentId={currentId}
                  hasFace={hasBots && !isByOwner}
                  isKept={(matter) =>
                    matter.id === currentId || waitingPart(matter) !== undefined
                  }
                />
              </GroupNode>
            ))}
          </ul>
        </TreeSection>
      )}
      {ended.length > 0 && (
        <TreeSection
          title="已完成"
          isExpanded={folded[endedKey] === false}
          onToggle={() => fold(endedKey, folded[endedKey] === false)}
        >
          <ul className="flex flex-col gap-0.5">
            {ended.map((matter) => (
              <MatterRow
                key={matter.id}
                matter={matter}
                isCurrent={matter.id === currentId}
                hasFace={hasBots}
              />
            ))}
            {endedTotal > endedLoaded && (
              <MoreRow
                icon={<CornerDownRightIcon className="ui-icon-14" />}
                label="更早的"
                onClick={() => void matters.loadEnded()}
              />
            )}
          </ul>
        </TreeSection>
      )}
    </nav>
  );
}

/** 收着的时候，里面有事等用户。 */
const WaitingDot = () => (
  <span className="flex w-6 shrink-0 justify-center">
    <StatusDot tone="warn" label="有事等你" hint="有事等你" />
  </span>
);

/** 一个项目或一个负责人，下面挂着它的事项；和会话页里的项目一个样子。 */
function GroupNode({
  group: { name, owner, isRemote = false },
  isExpanded,
  isLit,
  onToggle,
  children,
}: {
  readonly group: MatterGroup;
  readonly isExpanded: boolean;
  readonly isLit: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <li className="min-w-0">
      <section aria-label={name}>
        <div className="flex min-h-9 min-w-0 items-center gap-1 rounded-control pr-1 transition-colors hover:bg-hover">
          <NavigationRow
            layout="compound"
            aria-expanded={isExpanded}
            className={`min-h-9 items-center pr-1 ${owner ? "gap-2 pl-2" : "gap-2.5 pl-2.5"}`}
            onClick={onToggle}
          >
            {owner ? (
              <BotFace look={owner.look} size="tiny" />
            ) : (
              <TreeNodeGlyph isExpanded={isExpanded}>
                <ProjectGlyph
                  remote={isRemote}
                  multiple={false}
                  expanded={isExpanded}
                />
              </TreeNodeGlyph>
            )}
            <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-ink">
              {name}
            </span>
          </NavigationRow>
          {!isExpanded && isLit && <WaitingDot />}
        </div>
        <TreeBranch open={isExpanded}>
          <ul className={treeChildrenClass}>{children}</ul>
        </TreeBranch>
      </section>
    </li>
  );
}

/** 事情多时先列几件；等用户的、正看着的不管排第几都在。 */
function Rows({
  list,
  currentId,
  hasFace,
  isKept,
}: {
  readonly list: readonly Matter[];
  readonly currentId: string;
  readonly hasFace: boolean;
  readonly isKept: (matter: Matter) => boolean;
}) {
  const [isAll, setAll] = useState(false);
  const extra = list.filter(
    (matter, index) => index >= shownRows && !isKept(matter),
  );
  // 只藏得住一件时，折叠那一行并不省地方。
  const canFold = extra.length > 1;
  const shown =
    canFold && !isAll ? list.filter((matter) => !extra.includes(matter)) : list;
  return (
    <>
      {shown.map((matter) => (
        <MatterRow
          key={matter.id}
          matter={matter}
          isCurrent={matter.id === currentId}
          hasFace={hasFace}
        />
      ))}
      {canFold && (
        <MoreRow
          icon={
            isAll ? (
              <ChevronUpIcon className="ui-icon-14" />
            ) : (
              <CornerDownRightIcon className="ui-icon-14" />
            )
          }
          label={isAll ? "收起" : "展开其余事项"}
          count={isAll ? 0 : extra.length}
          onClick={() => setAll(!isAll)}
        />
      )}
    </>
  );
}

function MoreRow({
  icon,
  label,
  count = 0,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly count?: number;
  readonly onClick: () => void;
}) {
  return (
    <li>
      <NavigationRow
        className="min-h-[30px] gap-2.5 px-2.5 py-0.5 text-ink-mute hover:text-ink"
        onClick={onClick}
      >
        <span className="flex w-4 shrink-0 justify-center">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count > 0 && <span className="shrink-0 tabular-nums">+{count}</span>}
      </NavigationRow>
    </li>
  );
}

const cardDelayMs = 250;

function MatterRow({
  matter,
  isCurrent,
  hasFace,
}: {
  readonly matter: Matter;
  readonly isCurrent: boolean;
  /** 在末尾画上谁在办。 */
  readonly hasFace: boolean;
}) {
  const { view, threads, matters, openMatter } = useSupervisor();
  const owner = useBot(matter.owner);
  const all = useStore(matters.store, (state) => state.items);
  const waiting = useWaitingPart()(matter);
  const isLit = waiting !== undefined;
  const { part } = useMatterStatus(matter);
  // 等用户的是交出去的一份时，写那一份在等什么。
  const { text } = useMatterStatus(waiting ?? matter);
  const hasReply = useStore(threads.store, (state) =>
    all.some(
      (item) =>
        isUnread(state, item.id) && listedAs(item, all).id === matter.id,
    ),
  );
  const isHighlighted = useStore(
    view,
    ({ highlighted }) => highlighted === matter.id,
  );
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [hasCardMounted, setCardMounted] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hide = () => {
    clearTimeout(timer.current);
    setAnchor(null);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <li
      onPointerEnter={(event) => {
        if (event.pointerType === "touch" || isCurrent) return;
        const row = event.currentTarget;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setCardMounted(true);
          setAnchor(row.getBoundingClientRect());
        }, cardDelayMs);
      }}
      onPointerLeave={hide}
      onPointerDown={hide}
    >
      <NavigationRow
        aria-current={isCurrent || undefined}
        className={`min-h-[30px] gap-2.5 px-2.5 py-0.5 ${isHighlighted ? "bg-info-bg" : ""}`}
        onClick={() => openMatter(matter.id)}
      >
        <ProgressRing part={part} isLit={isLit} label={text} />
        <SidebarItemTitle>
          <span
            className={`${hasReply ? "font-semibold" : ""} ${matter.outcome ? "text-ink-mute" : ""}`}
          >
            {matter.title}
          </span>
        </SidebarItemTitle>
        {hasFace && (
          <span role="img" aria-label={`${owner.name}在办`} className="flex">
            <BotFace look={owner.look} size="tiny" />
          </span>
        )}
      </NavigationRow>
      {hasCardMounted && (
        <MatterCard matter={matter} anchor={anchor} isLit={isLit} text={text} />
      )}
    </li>
  );
}

const cardWidth = 300;
const cardGap = 8;

/** 停在一件事上时，想起它是什么、现在怎样。 */
function MatterCard({
  matter,
  anchor,
  isLit,
  text,
}: {
  readonly matter: Matter;
  readonly anchor: DOMRect | null;
  readonly isLit: boolean;
  readonly text: string;
}) {
  const projects = useProjects();
  const owner = useBot(matter.owner);
  const hasBots = useHasBots();
  const project = projectOf(matter);
  return createPortal(
    <HintSurface
      open={anchor !== null}
      unfoldFrom="left"
      style={
        anchor
          ? {
              left: Math.min(
                anchor.right + cardGap,
                window.innerWidth - cardWidth - cardGap,
              ),
              top: Math.max(
                cardGap,
                Math.min(anchor.top, window.innerHeight - 160),
              ),
              width: cardWidth,
            }
          : undefined
      }
      className="pointer-events-none fixed z-50 flex flex-col gap-1 px-3.5 py-3 text-ui-caption leading-relaxed"
    >
      <span className="font-semibold text-ink [overflow-wrap:anywhere]">
        {matter.title}
      </span>
      {matter.goal && matter.goal !== matter.title && (
        <span className="line-clamp-3 text-ink-soft [overflow-wrap:anywhere]">
          {matter.goal}
        </span>
      )}
      <span className={`mt-1 ${isLit ? "text-warn-ink" : "text-ink-mute"}`}>
        {text}
      </span>
      <span className="text-ui-sm text-ink-ghost tabular-nums">
        {[
          project && projects.name(project),
          hasBots && owner.name,
          timeText(matter.updatedAt),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </HintSurface>,
    document.body,
  );
}
