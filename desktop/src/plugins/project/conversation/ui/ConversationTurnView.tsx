import { liveWorkContext } from "./workMotion.ts";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { TurnChangesDock } from "../changes/TurnChangesDock.tsx";
import { TurnUsageBadge } from "./TurnUsageBadge.tsx";
import type { SessionItem } from "../types.ts";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { ConversationTurn } from "./conversationTurns.ts";
import { groupTurnWork, type TurnUnit } from "./turnGrouping.ts";
import { WorkGroupCard } from "./WorkGroupCard.tsx";
import { turnHistoryId, useExpansionState } from "./useExpansionState.ts";
import { AssistantMessage } from "./AssistantMessage.tsx";
import { ChevronRightIcon } from "../../../../shared/ui/icons.tsx";
import { SessionRunningIndicator } from "../../ui/SessionRunningIndicator.tsx";
import { formatWorkDuration } from "./clock.ts";
import { toolStatistics } from "./workSummary.ts";

/** 本机轮次使用发送到结轮的完整耗时。旧历史没有完整计时时仅按已有时间回放。 */
function turnWorkDurationMs(
  turn: ConversationTurn,
  now: number,
): number | null {
  const timing = turn.user?.performance;
  if (timing && (turn.running || timing.endedAt != null)) {
    const elapsed = (turn.running ? now : timing.endedAt!) - timing.startedAt;
    return elapsed >= 0 ? elapsed : null;
  }
  const starts: number[] = [];
  const ends: number[] = [];
  for (const item of turn.history) {
    if (item.kind !== "tool" && item.kind !== "thought") continue;
    if (item.startedAt !== null) starts.push(item.startedAt);
    ends.push(item.endedAt ?? item.startedAt ?? 0);
  }
  if (turn.user?.createdAt) {
    const t = Date.parse(turn.user.createdAt);
    if (!Number.isNaN(t)) starts.push(t);
  }
  if (starts.length === 0) return null;
  const startMs = Math.min(...starts);
  let endMs: number | null = null;
  if (!turn.running) {
    const candidates = ends.filter((t) => t > 0);
    if (turn.answer?.createdAt) {
      const t = Date.parse(turn.answer.createdAt);
      if (!Number.isNaN(t)) candidates.push(t);
    }
    if (candidates.length === 0) return null;
    endMs = Math.max(...candidates);
  }
  const elapsed = (endMs ?? now) - startMs;
  return elapsed >= 1000 ? elapsed : null;
}

function WorkGroup({
  unit,
  shimmer,
  renderItem,
}: {
  readonly unit: Extract<TurnUnit, { kind: "work" }>;
  readonly shimmer: boolean;
  readonly renderItem: (item: SessionItem) => ReactNode;
}) {
  const [open, setOpen] = useExpansionState(unit.id);
  // 稳定回调：WorkGroupCard 已 memo，内联箭头会击穿它
  const toggle = useCallback(() => setOpen((current) => !current), [setOpen]);
  return (
    <WorkGroupCard
      unit={unit}
      expanded={open}
      onToggle={toggle}
      shimmer={shimmer}
      renderItem={renderItem}
    />
  );
}

function ConversationTurnViewBase({
  turn,
  isTalkOnly = false,
  collapseHistory = false,
  animateHistory = false,
  revealHistory = false,
  workGroupShimmerPaused = false,
  renderItem,
}: {
  readonly turn: ConversationTurn;
  /** 不显示过程：在做时只有一个动着的标记，做完只剩回答；没做成的写出原因。 */
  readonly isTalkOnly?: boolean;
  readonly collapseHistory?: boolean;
  readonly animateHistory?: boolean;
  readonly revealHistory?: boolean;
  readonly workGroupShimmerPaused?: boolean;
  readonly renderItem: (item: SessionItem) => ReactNode;
}) {
  const units = useMemo(() => groupTurnWork(turn.history), [turn.history]);
  const statistics = useMemo(
    () => toolStatistics(turn.history),
    [turn.history],
  );
  const reported =
    turn.tokenCounts === undefined ? turn.user?.turnUsage : turn.tokenCounts;
  const samples = turn.user?.messageUsage;
  const usage = reported ?? (samples?.length ? { samples } : reported);
  const [historyExpanded, setHistoryExpanded] = useExpansionState(
    turnHistoryId(turn.id),
  );
  const canCollapse =
    collapseHistory && turn.canCollapseHistory && units.length > 0;
  const historyVisible = !canCollapse || historyExpanded || revealHistory;
  const latestWorkGroup = useMemo(
    () =>
      units.reduce<TurnUnit | undefined>(
        (latest, unit) => (unit.kind === "work" ? unit : latest),
        undefined,
      ),
    [units],
  );
  // 复制和时间只属于轮次最终回答。
  const renderWorkItem = (item: SessionItem): ReactNode =>
    item.kind === "assistant" ? (
      <AssistantMessage item={item} showActions={false} />
    ) : (
      renderItem(item)
    );
  // 运行中的回合每秒跳一次时长；结束后跨度固定，不再挂定时器。
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!turn.running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [turn.running]);
  const workMs = turnWorkDurationMs(turn, now);
  const duration = turn.stopped
    ? "已停止"
    : workMs !== null
      ? `${turn.running ? "工作中" : "已工作"} ${workMs < 1000 ? "不足 1 秒" : formatWorkDuration(workMs)}`
      : turn.running
        ? "工作中"
        : "已处理";
  const status = (
    <>
      <span>{duration}</span>
      {statistics && (
        <span className="text-ui-sm">
          {" · "}
          {!turn.user && "可见 "}
          {statistics}
        </span>
      )}
    </>
  );
  const statusClass =
    "turn-process-row border-b border-line/50 pb-2 text-ui-base";
  const history = (units.length > 0 || turn.running) && (
    <liveWorkContext.Provider value={turn.running && !workGroupShimmerPaused}>
      <div className="space-y-4 pt-4">
        {units.map((unit) =>
          unit.kind === "item" ? (
            <div key={unit.id}>{renderWorkItem(unit.item)}</div>
          ) : (
            <WorkGroup
              key={unit.id}
              unit={unit}
              shimmer={
                turn.running &&
                !workGroupShimmerPaused &&
                unit === latestWorkGroup
              }
              renderItem={renderItem}
            />
          ),
        )}
        {turn.running && (
          <SessionRunningIndicator
            surface="conversation"
            paused={workGroupShimmerPaused}
          />
        )}
      </div>
    </liveWorkContext.Provider>
  );
  if (isTalkOnly) {
    // 说完又去做事、没再开口的，最后说的那句就是回答。
    const answer =
      turn.answer ??
      (turn.running
        ? undefined
        : turn.history
            .filter(
              (item) => item.kind === "assistant" && item.text.trim() !== "",
            )
            .at(-1));
    return (
      <div className="group/assistant-turn space-y-5">
        {turn.user && (
          <div data-query-id={turn.user.id}>{renderItem(turn.user)}</div>
        )}
        {turn.running && (
          <SessionRunningIndicator
            surface="conversation"
            paused={workGroupShimmerPaused}
          />
        )}
        {answer && renderItem(answer)}
        {/* 没做成的原因不算过程，不能不说。 */}
        {turn.history.map(
          (item) =>
            item.kind === "system" &&
            item.level !== "info" && (
              <Fragment key={item.id}>{renderItem(item)}</Fragment>
            ),
        )}
        {turn.stopped && <p className="text-ui-sm text-ink-mute">已停止</p>}
      </div>
    );
  }
  return (
    <div className="group/assistant-turn space-y-5">
      {turn.user && (
        <div data-query-id={turn.user.id}>{renderItem(turn.user)}</div>
      )}
      {(units.length > 0 ||
        turn.running ||
        turn.stopped ||
        (turn.user && turn.answer)) && (
        <div>
          {canCollapse ? (
            <NavigationRow
              layout="compound"
              type="button"
              aria-expanded={historyVisible}
              disabled={revealHistory}
              onClick={() => setHistoryExpanded(!historyVisible)}
              className={`${statusClass} flex w-full items-center gap-2 text-left`}
            >
              {status}
              <ChevronRightIcon
                className={`ui-icon-16 shrink-0 transition-transform ${historyVisible ? "rotate-90" : ""}`}
              />
            </NavigationRow>
          ) : (
            <div className={statusClass}>{status}</div>
          )}
          {animateHistory ? (
            <div
              inert={!historyVisible}
              aria-hidden={!historyVisible}
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                historyVisible ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0"
              }`}
            >
              <div className="min-h-0 overflow-hidden">{history}</div>
            </div>
          ) : (
            historyVisible && history
          )}
        </div>
      )}
      {/* 结轮只更新用量，保持最终回答的组件层级稳定。 */}
      {turn.answer && (
        <AssistantMessage
          item={turn.answer}
          usage={turn.running ? undefined : usage}
        />
      )}
      <TurnChangesDock userId={turn.id} />
      {!turn.answer && !turn.running && usage !== undefined && (
        <div className="opacity-0 transition-opacity focus-within:opacity-100 group-hover/assistant-turn:opacity-100 [@media(hover:none)]:opacity-100">
          <TurnUsageBadge usage={usage} />
        </div>
      )}
    </div>
  );
}

/** memo：turn 对象经 conversationTurns 的引用稳定性缓存，流式 chunk 间
 * 历史 turn 引用不变则整树跳过——每个 chunk 只有运行中的最后回合重渲染。 */
export const ConversationTurnView = memo(ConversationTurnViewBase);
