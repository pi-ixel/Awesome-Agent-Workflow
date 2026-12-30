/**
 * 首页最下面一屏：狐狸和现在要问他的那一句，一次只问一件。
 *
 * - 一进来只看到这一屏，以前说过的在上面，往上翻；
 * - 他说过话之后，这一屏从他刚说的那句开始，回应和下一句接在后面；
 * - 它自己刚问了一句的，先等他答，不再摆别的。
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ReferenceLink } from "../../../shared/ui/ReferenceLink.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { ChevronUpIcon, TriangleAlertIcon } from "../../../shared/ui/icons.tsx";
import type { LiveSessionSnapshot } from "../../project/service.ts";
import { askQueue, isAsked } from "../matters/asks.ts";
import { isOpen, type Matter } from "../matters/model.ts";
import { lastReplyOf } from "../works/runner.ts";
import { AskLine, SessionAction, useAskText } from "./Asks.tsx";
import type { SupervisorPortraitPose } from "./fox/assets.ts";
import { SupervisorPortrait } from "./fox/SupervisorPortrait.tsx";
import { PendingPermissions } from "./LedgerView.tsx";
import {
  useAsking,
  useRun,
  useSchedules,
  useSupervisor,
} from "./supervisorHooks.ts";

const noItems: LiveSessionSnapshot["items"] = [];

/** 这段对话里最近说的：他最后一句是什么时候说的，它回了什么，是不是还在回。 */
export function useLatestTalk() {
  const { project } = useSupervisor();
  const { session } = project.conversation.foreground;
  const items = useRegisteredSnapshot(session, (state) => state?.items);
  const isRunning =
    useRegisteredSnapshot(session, (state) => state?.isAgentRunning) ?? false;
  const all = items ?? noItems;
  const last = all
    .filter((item) => item.kind === "user" && !item.display?.isNotice)
    .at(-1);
  return {
    saidAt: last?.kind === "user" ? Date.parse(last.createdAt) : 0,
    reply: lastReplyOf(all),
    isRunning,
    hasTalked: all.length > 0,
  };
}

export function HomeTail({
  hasEarlier,
  hasNews,
}: {
  /** 前面还有别的段。 */
  readonly hasEarlier: boolean;
  /** 打开时有没看过的回复，从那里看起。 */
  readonly hasNews: boolean;
}) {
  const { matters, ledger } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const isLoaded = useStore(matters.store, (state) => state.isLoaded);
  const hasRequest = useStore(ledger.store, ({ permissions }) =>
    permissions.some(({ status }) => status === "pending"),
  );
  const asking = useAsking();
  const [openedAt] = useState(Date.now);
  const { saidAt, reply, isRunning, hasTalked } = useLatestTalk();
  // 它还在回他的时候进来的，也从他那句看起，回完了也不跳走。
  const [wasRunning, setWasRunning] = useState(isRunning);
  if (isRunning && !wasRunning) setWasRunning(true);
  const isTalking = hasNews || wasRunning || saidAt > openedAt;
  const [ask] = askQueue(items, asking);
  // 上次停在它问他的一句上，还没有别的事要问：接着那句看起。
  const isLeftOpen = !hasRequest && !ask && isAsked(reply, "");
  const isResuming = isTalking || isLeftOpen;
  const box = useOneScreen(isResuming);

  const isBare = !hasTalked && !hasEarlier && !items.length;
  const hasOpenMatters = items.some(isOpen);
  let content: ReactNode = null;
  if (isRunning) content = null;
  else if (hasRequest)
    content = (
      <Say pose="consult">
        <p>我想动手做一件事，要你允许。</p>
        <div className="w-full max-w-xl text-left">
          <PendingPermissions />
        </div>
      </Say>
    );
  else if (ask) content = <Ask matter={ask} reply={isTalking ? reply : ""} />;
  else if (isLeftOpen) content = null;
  else if (isLoaded)
    content = (
      <Say pose={!isBare && hasOpenMatters ? "settled" : "ready"}>
        <p>
          {isBare
            ? "想做什么，说一声就行。"
            : hasOpenMatters
              ? "没别的事了，剩下的我盯着。"
              : "手上没有别的事了，想做什么说一声。"}
        </p>
        {isBare && <Starters />}
      </Say>
    );
  return (
    <div ref={box} aria-label="现在" role="region" className="flex flex-col">
      {!isResuming && (hasTalked || hasEarlier) && <Upward />}
      {content}
      {!isResuming && <Results />}
    </div>
  );
}

function Ask({
  matter,
  reply,
}: {
  readonly matter: Matter;
  /** 它刚回他的那句。 */
  readonly reply: string;
}) {
  const text = useAskText(matter);
  // 刚反问了他，或刚说的就是这件：等他答，不再摆一遍。
  if (reply && isAsked(reply, text)) return <Say pose="reviewing" />;
  return (
    <Say pose="consult">
      <div>
        <AskLine matter={matter} isLarge />
      </div>
      <SessionAction matter={matter} />
    </Say>
  );
}

function Say({
  pose,
  children,
}: {
  readonly pose: SupervisorPortraitPose;
  readonly children?: ReactNode;
}) {
  return (
    <div className="my-auto flex flex-col items-center gap-5 pt-3 pb-10 text-center">
      <SupervisorPortrait pose={pose} size="hero" />
      {children && (
        <div className="flex w-full max-w-2xl flex-col items-center gap-4 text-ui-xl leading-loose text-balance text-ink *:max-w-full">
          {children}
        </div>
      )}
    </div>
  );
}

/** 第一次用，不知道能说什么时点一句。 */
function Starters() {
  const { chat } = useSupervisor();
  const quickActions = useStore(chat.store, (state) => state.quickActions);
  return (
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
  );
}

function Upward() {
  return (
    <IconButton
      iconSize="compact"
      aria-label="历史对话"
      data-hint="历史对话"
      className="shrink-0 self-center rounded-control text-ink-ghost hover:bg-surface-hover hover:text-ink"
      onClick={(event) =>
        event.currentTarget
          .closest("[data-session-messages]")
          ?.scrollTo({ top: 0, behavior: "smooth" })
      }
    >
      <ChevronUpIcon className="ui-icon-16" />
    </IconButton>
  );
}

/** 定时任务刚交来的，当成文件放在下面，点了在右边看。 */
function Results() {
  const { scheduledTasks } = useSupervisor();
  const run = useRun();
  const { tasks, runs } = useSchedules();
  const openedRun = useStore(scheduledTasks.store, (state) => state.openedRun);
  const fresh = runs.filter(({ id, unread }) => unread || id === openedRun);
  if (!fresh.length) return null;
  return (
    <ul
      aria-label="刚送来的"
      className="flex flex-wrap justify-center gap-2 pb-3"
    >
      {fresh.map((item) => {
        const name = tasks.find(({ id }) => id === item.taskId)?.name ?? "结果";
        const isDone = item.status === "success";
        return (
          <li key={item.id} className="max-w-full min-w-0">
            <ReferenceLink
              icon={
                isDone ? (
                  <FileDisplayIcon
                    name={resolveIconName("结果.md")}
                    className="ui-icon-16 shrink-0 self-center"
                  />
                ) : (
                  <TriangleAlertIcon className="ui-icon-14 mx-px shrink-0 self-center text-warn-ink" />
                )
              }
              onClick={() => void run(scheduledTasks.openRunDetails(item.id))}
            >
              {name}
              {isDone ? "" : item.status === "waiting" ? " 待授权" : " 没做成"}
            </ReferenceLink>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 撑满一屏：刚进来时整屏都是它；说过话之后，从他最后那句到这里正好一屏。
 * 消息流跟着内容贴底，所以只要高度对，进来看到的就是这一屏。
 */
function useOneScreen(isTalking: boolean): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = box.current;
    const scroll = own?.closest<HTMLElement>("[data-session-messages]");
    if (!own || !scroll) return;
    const fit = () => {
      const { paddingTop, paddingBottom } = getComputedStyle(scroll);
      const room =
        scroll.clientHeight -
        parseFloat(paddingTop) -
        parseFloat(paddingBottom);
      const queries = isTalking
        ? scroll.querySelectorAll("[data-query-id]")
        : null;
      const said =
        queries && queries.length > 0 ? queries[queries.length - 1] : undefined;
      const above = said
        ? own.getBoundingClientRect().top - said.getBoundingClientRect().top
        : 0;
      const height = `${Math.max(0, Math.floor(room - above))}px`;
      if (own.style.minHeight !== height) own.style.minHeight = height;
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(scroll);
    const turns = scroll.querySelector("ol");
    if (turns) observer.observe(turns);
    return () => observer.disconnect();
  }, [isTalking]);
  return box;
}
