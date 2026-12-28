/** Supervisor 侧栏：最上面是它自己，下面按项目列出在推进的事项，做完的收在最后。 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { StatusDot } from "../../../shared/ui/controls.tsx";
import {
  ChevronRightIcon,
  ChevronUpIcon,
  CornerDownRightIcon,
  InboxIcon,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import { needsUser } from "../matters/asks.ts";
import { isOpen, projectOf, type Matter } from "../matters/model.ts";
import { mainThread } from "../threads/threads.ts";
import { SupervisorPortrait } from "./fox/SupervisorPortrait.tsx";
import { isUnread } from "./notice.ts";
import { ProgressRing, useMatterStatus } from "./parts.tsx";
import {
  timeText,
  useAsking,
  useInboxSummary,
  useProjects,
  useSupervisor,
} from "./supervisorHooks.ts";

/** 一个项目先列这么多件，和项目里的会话一样。 */
const shownRows = 5;
/** 还没定在哪个项目做的。 */
const loose = { key: "", name: "其他" } as const;
/** 收没收起和项目记在一起；默认收着。 */
const endedKey = "#ended";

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
      <Matters />
    </section>
  );
}

function Self() {
  const { view, threads, openThread } = useSupervisor();
  const page = useStore(view, (state) => state.page);
  const threadId = useStore(view, (state) => state.threadId);
  const isAsking = useStore(threads.store, ({ asking }) =>
    asking.includes(mainThread),
  );
  const hasReply = useStore(threads.store, (state) =>
    isUnread(state, mainThread),
  );
  const isCurrent = page === "chat" && threadId === mainThread;
  const news = isAsking ? "待授权" : hasReply ? "有新回复" : "";
  const isSettings = page === "settings" || page === "records";
  return (
    <div
      className={`flex shrink-0 items-center rounded-control pr-1 ${isCurrent ? "bg-linear-to-r from-skill-reference-lilac/15 to-(--color-selected) to-60%" : "hover:bg-surface-hover"}`}
    >
      <NavigationRow
        layout="compound"
        aria-current={isCurrent || undefined}
        className="min-h-12 items-center gap-2.5 px-2 text-ui-base font-semibold text-ink"
        onClick={() => openThread(mainThread)}
      >
        <span className="relative shrink-0">
          <SupervisorPortrait pose="ready" size="avatar" />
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
        <span className="min-w-0 truncate">Supervisor</span>
      </NavigationRow>
      <IconButton
        iconSize="compact"
        aria-label="设置"
        data-hint="设置"
        aria-current={(isSettings && "page") || undefined}
        className={`rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink ${isSettings ? "bg-(--color-selected) text-ink" : ""}`}
        onClick={() =>
          view.setState({ page: "settings", error: "", recordsOf: null })
        }
      >
        <SettingsIcon className="ui-icon-16" />
      </IconButton>
    </div>
  );
}

/** 独立汇报箱入口：待拍板和定时汇报集中在这里，不挤占主对话。 */
function InboxEntry() {
  const { view } = useSupervisor();
  const page = useStore(view, (state) => state.page);
  const { total, actionCount } = useInboxSummary();
  const isCurrent = page === "inbox";
  return (
    <NavigationRow
      aria-current={isCurrent ? "page" : undefined}
      className="gap-2.5 px-2.5 text-ui-base font-medium text-ink"
      onClick={() =>
        view.setState({ page: "inbox", error: "", recordsOf: null })
      }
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

interface ProjectGroup {
  readonly key: string;
  readonly name: string;
  readonly list: readonly Matter[];
}

/** 先后和项目列表一样，不跟着进展跳来跳去；还没定项目的放最后。 */
function useProjectGroups(items: readonly Matter[]): readonly ProjectGroup[] {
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
      list: list.sort((a, b) => b.createdAt - a.createdAt),
    }))
    .sort(
      (a, b) =>
        order(a.key) - order(b.key) || a.name.localeCompare(b.name, "zh-CN"),
    );
}

function Matters() {
  const { view, matters } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const isLoaded = useStore(matters.store, (state) => state.isLoaded);
  const endedTotal = useStore(matters.store, (state) => state.endedTotal);
  const page = useStore(view, (state) => state.page);
  const threadId = useStore(view, (state) => state.threadId);
  const folded = useStore(view, (state) => state.folded);
  const asking = useAsking();
  const groups = useProjectGroups(items.filter(isOpen));
  const ended = items
    .filter((matter) => !isOpen(matter))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const currentId = page === "chat" ? threadId : "";
  const isWaiting = ({ list }: ProjectGroup) =>
    list.some((matter) => needsUser(matter, asking));
  const holdsCurrent = ({ list }: ProjectGroup) =>
    list.some(({ id }) => id === currentId);
  const fold = (key: string, isFolded: boolean) =>
    view.setState((state) => ({
      folded: { ...state.folded, [key]: isFolded },
    }));

  // 第一次见到的项目：有事等用户就展开，没有就收着；之后照用户自己的来。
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
    // 只在出现没见过的项目时定一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshKeys]);

  // 从别处打开一件事时，把它露出来；之后仍可以自己收起。
  const homeKey = ended.some(({ id }) => id === currentId)
    ? endedKey
    : groups.find(holdsCurrent)?.key;
  useEffect(() => {
    if (currentId && homeKey !== undefined) fold(homeKey, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, homeKey]);

  return (
    <nav
      aria-label="事项"
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pb-2"
    >
      {groups.map((group) => (
        <Group
          key={group.key}
          name={group.name}
          isOpen={folded[group.key] === false}
          isLit={isWaiting(group)}
          onToggle={() => fold(group.key, folded[group.key] === false)}
        >
          <Rows
            list={group.list}
            isKept={(matter) =>
              matter.id === currentId || needsUser(matter, asking)
            }
          />
        </Group>
      ))}
      {ended.length > 0 && (
        <div className="border-t border-line pt-2.5">
          <Group
            name="已完成"
            isOpen={folded[endedKey] === false}
            onToggle={() => fold(endedKey, folded[endedKey] === false)}
          >
            {ended.map((matter) => (
              <MatterRow key={matter.id} matter={matter} />
            ))}
            {endedTotal > ended.length && (
              <MoreRow
                icon={<CornerDownRightIcon className="ui-icon-14" />}
                label="更早的"
                onClick={() => void matters.loadEnded()}
              />
            )}
          </Group>
        </div>
      )}
    </nav>
  );
}

function Group({
  name,
  isOpen: isExpanded,
  isLit = false,
  onToggle,
  children,
}: {
  readonly name: string;
  readonly isOpen: boolean;
  readonly isLit?: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  // 收着的时候，里面有事等用户，名字亮起来。
  const tone =
    isLit && !isExpanded ? "text-warn-ink" : "text-ink-mute hover:text-ink";
  return (
    <section aria-label={name} className="group/section min-w-0">
      <NavigationRow
        layout="tree"
        aria-expanded={isExpanded}
        className={`gap-1 pl-2.5 text-ui-sm font-medium ${tone}`}
        onClick={onToggle}
      >
        <span className="min-w-0 truncate">{name}</span>
        <ChevronRightIcon
          className={`ui-icon-14 shrink-0 text-ink-ghost ${treeChevronClass} ${isExpanded ? "rotate-90 opacity-0 group-focus-within/section:opacity-100 group-hover/section:opacity-100 [@media(hover:none)]:opacity-100" : ""}`}
        />
      </NavigationRow>
      <TreeBranch open={isExpanded}>
        <ul className="flex flex-col">{children}</ul>
      </TreeBranch>
    </section>
  );
}

/** 事情多时先列几件；等用户的、正看着的不管排第几都在。 */
function Rows({
  list,
  isKept,
}: {
  readonly list: readonly Matter[];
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
        <MatterRow key={matter.id} matter={matter} />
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
        className="gap-2.5 px-2.5 text-ink-mute hover:text-ink"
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

function MatterRow({ matter }: { readonly matter: Matter }) {
  const { view, threads, openMatter } = useSupervisor();
  const { part, isLit, text } = useMatterStatus(matter);
  const hasReply = useStore(threads.store, (state) =>
    isUnread(state, matter.id),
  );
  const isCurrent = useStore(
    view,
    ({ page, threadId }) => page === "chat" && threadId === matter.id,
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
        className={`gap-2.5 px-2.5 ${isHighlighted ? "bg-info-bg" : ""}`}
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
        {[project && projects.name(project), timeText(matter.updatedAt)]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </HintSurface>,
    document.body,
  );
}
