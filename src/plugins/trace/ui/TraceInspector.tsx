import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePanelLocation } from "../../../shared/ui/panelLocation.ts";
import type { TraceReader } from "../service.ts";
import {
  toolStatus,
  type Agent,
  type Step,
  type TraceModel,
} from "../model/index.ts";
import { inspectRounds, type InspectorRound } from "../model/inspector.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import {
  ArrowRightIcon,
  BarChart3Icon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CodeIcon,
  FileIcon,
  FolderGlyph,
  TriangleAlertIcon,
} from "../../../shared/ui/icons.tsx";
import { StatusLabel } from "./TraceStatus.tsx";
import { TraceTree } from "./TraceTree.tsx";
import { RoundTimeline, TraceUsage } from "./TraceAnalysis.tsx";
import {
  duration,
  Fold,
  RoundConversation,
  StepDetail,
} from "./StepDetail.tsx";
import { TraceEvidence } from "./TraceEvidence.tsx";

type Selection = { round: string; step?: string; tool?: string };

function firstSelection(group: InspectorRound): Selection {
  return { round: group.round.id, step: group.failedSteps[0]?.id };
}

export function TraceInspector({
  model,
  reader,
  agentId,
  active,
  retries,
  partial,
}: {
  model: TraceModel;
  reader: TraceReader;
  agentId: string;
  active?: ReadonlySet<string>;
  retries: Set<() => Promise<void>>;
  partial: boolean;
}) {
  const isChrys = agentId === "chrys";
  const groups = useMemo(() => inspectRounds(model, isChrys), [model, isChrys]);
  const agents = useMemo(
    () => new Map(model.agents.map((agent) => [agent.file.name, agent])),
    [model.agents],
  );
  const last = groups.at(-1);
  const latest = last?.round.id ? last : groups.at(-2);
  const fallback = latest ?? groups.at(-1);
  const location = usePanelLocation();
  const [selection, setSelection] = useState(() => {
    const match = groups.find(
      (entry) => entry.round.id === location?.read("round"),
    );
    if (!match) return fallback && firstSelection(fallback);
    const step = match.steps.find(
      (entry) => entry.id === location?.read("step"),
    );
    return step
      ? {
          round: match.round.id,
          step: step.id,
          tool: location?.read("tool") || undefined,
        }
      : firstSelection(match);
  });
  useLayoutEffect(() => {
    if (!selection) return;
    location?.save("round", selection.round);
    location?.save("step", selection.step ?? "");
    location?.save("tool", selection.tool ?? "");
  }, [location, selection]);
  const [seenLatest, setSeenLatest] = useState(latest?.round.id);
  const group = groups.find((entry) => entry.round.id === selection?.round);
  if (!group && fallback) {
    setSelection(firstSelection(fallback));
    setSeenLatest(latest?.round.id);
  } else if (
    latest &&
    seenLatest != null &&
    !groups.some((entry) => entry.round.id === seenLatest)
  ) {
    setSeenLatest(latest.round.id);
  }
  const hasNewRound = latest && group && latest.round.id !== seenLatest;
  const step = group?.steps.find((entry) => entry.id === selection?.step);
  const child = step && agents.get(step.source);
  const [isTime, setTime] = useState(false);
  const [isDrawerOpen, setDrawerOpen] = useState(false);
  const [focusedAgent, setFocusedAgent] = useState<string>();
  const remembered = useRef(new Map<string, string>());
  const pane = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const evidence = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const timelineDetail = useRef<HTMLDivElement>(null);
  const drawerButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef({ steps: 0, time: 0 });
  const nextFocus = useRef<
    "round" | "step" | "timeDetail" | "evidence" | "restore"
  >(undefined);
  const detailId = useId();
  const drawerId = useId();

  useLayoutEffect(() => {
    const target = nextFocus.current;
    nextFocus.current = undefined;
    if (target === "restore" && pane.current) {
      pane.current.scrollTop = scroll.current[isTime ? "time" : "steps"];
    } else if (target === "round") {
      if (pane.current) pane.current.scrollTop = 0;
      title.current?.focus({ preventScroll: true });
    } else if (
      target === "step" ||
      target === "timeDetail" ||
      target === "evidence"
    ) {
      const node =
        target === "step"
          ? selectedRow.current
          : target === "timeDetail"
            ? timelineDetail.current
            : evidence.current;
      node?.scrollIntoView({ block: "nearest" });
      node?.focus({ preventScroll: true });
    }
  }, [selection, isTime, focusedAgent]);

  const pickRound = (entry: InspectorRound, restoreStep = false) => {
    const rememberedStep = restoreStep
      ? remembered.current.get(entry.round.id)
      : undefined;
    nextFocus.current = "round";
    scroll.current = { steps: 0, time: 0 };
    setSelection(
      rememberedStep && entry.numbers.has(rememberedStep)
        ? { round: entry.round.id, step: rememberedStep }
        : firstSelection(entry),
    );
    setDrawerOpen(false);
    setFocusedAgent(undefined);
    if (entry === latest) setSeenLatest(entry.round.id);
  };
  const choose = (entry: Step, tool?: string) => {
    nextFocus.current = "step";
    if (entry.round !== group?.round.id) {
      scroll.current = { steps: 0, time: 0 };
      setFocusedAgent(undefined);
    }
    remembered.current.set(entry.round, entry.id);
    setSelection({ round: entry.round, step: entry.id, tool });
    setTime(false);
    setDrawerOpen(false);
    if (entry.round === latest?.round.id) setSeenLatest(entry.round);
  };
  const selectTimeStep = (entry: Step) => {
    nextFocus.current = "timeDetail";
    remembered.current.set(entry.round, entry.id);
    setSelection({
      round: entry.round,
      step: entry.id,
      tool: step?.id === entry.id ? selection?.tool : undefined,
    });
  };
  const openAgent = (id: string) => {
    const agent = model.agents.find(
      (entry) => entry.id === id || entry.file.name === id,
    );
    const entry =
      agent?.steps.find((candidate) => candidate.round === group?.round.id) ??
      agent?.steps[0];
    if (entry) choose(entry);
    else if (agent) {
      nextFocus.current = "evidence";
      setFocusedAgent(agent.id);
      setSelection({ ...selection! });
    }
  };
  const closeDrawer = () => {
    setDrawerOpen(false);
    drawerButton.current?.focus();
  };
  const openDetail = step && (
    <StepDetail
      key={JSON.stringify([step.id, selection?.tool])}
      step={step}
      childUser={child?.user}
      reader={reader}
      retries={retries}
      focus={selection?.tool}
      active={active}
      isChrys={isChrys}
      onAgent={openAgent}
    />
  );
  const span =
    group && group.end >= group.start
      ? duration(group.end - group.start)
      : undefined;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col @min-[40rem]/trace:flex-row">
      <div className="shrink-0 border-b border-line bg-surface px-2 @min-[40rem]/trace:hidden">
        <ActionButton
          ref={drawerButton}
          tone="ghost"
          size="compact"
          trailingIcon={<ChevronDownIcon />}
          className="max-w-full"
          labelOverflow="truncate"
          data-hint={group?.round.title}
          aria-expanded={isDrawerOpen}
          aria-controls={drawerId}
          aria-label="选择轮次"
          onClick={() => setDrawerOpen(!isDrawerOpen)}
        >
          {group
            ? group.label + (group.round.id ? " · " + group.round.title : "")
            : "轮次"}
        </ActionButton>
      </div>
      {isDrawerOpen && (
        <ActionButton
          tone="ghost"
          aria-label="关闭轮次选择"
          className="absolute inset-0 z-10 bg-overlay-shade/30 @min-[40rem]/trace:hidden"
          onClick={closeDrawer}
        />
      )}
      <aside
        id={drawerId}
        data-glass-layer={isDrawerOpen ? "floating" : "chrome"}
        aria-label="会话轮次"
        onKeyDown={(event) => {
          if (event.key === "Escape" && isDrawerOpen) closeDrawer();
        }}
        className={`${isDrawerOpen ? "absolute inset-y-0 left-0 z-20 flex w-4/5 max-w-72" : "hidden"} min-h-0 flex-col border-r border-line bg-surface @min-[40rem]/trace:static @min-[40rem]/trace:flex @min-[40rem]/trace:w-[clamp(11rem,24%,15rem)] @min-[40rem]/trace:shrink-0`}
      >
        <TraceTree
          groups={groups}
          agents={agents}
          selected={group}
          step={step}
          choose={choose}
          jump={pickRound}
        />
      </aside>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {hasNewRound && (
          <div className="absolute top-3 right-4 z-1 @min-[40rem]/trace:top-5 @min-[40rem]/trace:right-[clamp(1rem,3cqw,2.5rem)]">
            <ActionButton
              tone="secondary"
              size="compact"
              trailingIcon={<ArrowRightIcon />}
              onClick={() => pickRound(latest)}
            >
              查看最新轮
            </ActionButton>
          </div>
        )}
        <span className="sr-only" role="status">
          {hasNewRound ? "轨迹有新一轮记录" : ""}
        </span>
        <div
          ref={pane}
          className="trace-canvas min-h-0 min-w-0 flex-1 overflow-auto px-3 py-4 @min-[40rem]/trace:px-[clamp(1rem,3cqw,2.5rem)] @min-[40rem]/trace:py-6"
        >
          {!group ? (
            <p className="text-ui-sm text-ink-mute">暂无轮次记录。</p>
          ) : (
            <div className="mx-auto max-w-[52.5rem] space-y-3 text-ui-sm">
              <header className="space-y-2 border-b border-line pb-4">
                <div className="flex min-h-6 items-center">
                  <span className="text-ui-caption font-medium text-ink-mute">
                    {group.round.id ? group.label : "会话轨迹"}
                  </span>
                </div>
                <h2
                  ref={title}
                  tabIndex={-1}
                  className="break-words text-ui-settings-title font-semibold leading-tight tracking-tight"
                >
                  {group.round.id ? group.round.title : "未归属"}
                </h2>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-caption tabular-nums text-ink-mute">
                  {span && <span>记录跨度 {span}</span>}
                  <span>{group.steps.length} 个步骤</span>
                  {group.failedSteps.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-danger-ink">
                      <TriangleAlertIcon aria-hidden className="ui-icon-14" />
                      {group.failedSteps.length} 个步骤含失败
                    </span>
                  )}
                  {group.round.compressed && <span>上下文已压缩</span>}
                </p>
              </header>
              <section aria-label="执行过程" className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">执行过程</h3>
                  {group.steps.length > 0 && (
                    <ActionButton
                      tone="ghost"
                      size="compact"
                      leadingIcon={<BarChart3Icon />}
                      onClick={() => {
                        scroll.current[isTime ? "time" : "steps"] =
                          pane.current?.scrollTop ?? 0;
                        nextFocus.current = "restore";
                        setTime(!isTime);
                      }}
                    >
                      {isTime ? "按步骤查看" : "按时间查看"}
                    </ActionButton>
                  )}
                </div>
                {group.round.user && !group.steps.length && (
                  <p className="text-ink-mute">
                    这轮只保存了对话，没有执行步骤记录。
                  </p>
                )}
                {isTime && group.steps.length > 0 ? (
                  <>
                    <RoundTimeline
                      key={group.round.id}
                      group={group}
                      agents={agents}
                      selected={step}
                      choose={selectTimeStep}
                    />
                    {openDetail && (
                      <div
                        ref={timelineDetail}
                        tabIndex={-1}
                        className="rounded-control border border-line bg-surface p-3"
                      >
                        <h4 className="mb-2 font-semibold">{step?.title}</h4>
                        {openDetail}
                      </div>
                    )}
                  </>
                ) : (
                  <RoundSteps
                    key={group.round.id}
                    group={group}
                    agents={agents}
                    active={active}
                    step={step}
                    select={(entry) => {
                      if (entry !== step)
                        remembered.current.set(entry.round, entry.id);
                      setSelection({
                        round: entry.round,
                        step: entry === step ? undefined : entry.id,
                      });
                    }}
                    selectedRow={selectedRow}
                    detailId={detailId}
                  >
                    {openDetail}
                  </RoundSteps>
                )}
              </section>
              <RoundConversation
                key={group.round.id}
                user={group.round.user}
                replies={group.round.replies}
                reader={reader}
                retries={retries}
              />
              <div ref={evidence} tabIndex={-1}>
                <Fold
                  key={JSON.stringify([group.round.id, focusedAgent])}
                  section
                  initial={!!focusedAgent}
                  title={
                    <>
                      <FolderGlyph className="ui-icon-14 text-ink-mute" />
                      文件与子代理
                    </>
                  }
                >
                  <TraceEvidence
                    model={model}
                    round={group.round.id}
                    roundName={(id) =>
                      groups.find((entry) => entry.round.id === id)?.label ??
                      "未归属"
                    }
                    active={active}
                    isChrys={isChrys}
                    choose={choose}
                    focusedAgent={focusedAgent}
                  />
                </Fold>
                <Fold section title="用量详情">
                  <TraceUsage
                    group={group}
                    groups={groups}
                    partial={partial}
                    isMissingMetrics={!isChrys && !model.hasMetrics}
                    jump={(entry) => pickRound(entry, true)}
                  />
                </Fold>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RoundSteps({
  group,
  agents,
  active,
  step,
  select,
  selectedRow,
  detailId,
  children,
}: {
  group: InspectorRound;
  agents: Map<string, Agent>;
  active?: ReadonlySet<string>;
  step?: Step;
  select: (step: Step) => void;
  selectedRow: React.RefObject<HTMLButtonElement | null>;
  detailId: string;
  children: React.ReactNode;
}) {
  const [limit, setLimit] = useState(100);
  const failures = useMemo(
    () => new Set(group.failedSteps),
    [group.failedSteps],
  );
  return (
    <>
      {group.steps.length > 0 && (
        <div className="trace-step-rail">
          {group.steps
            .filter((entry, index) => index < limit || entry === step)
            .map((entry) => {
              const isOpen = entry === step;
              const agent = agents.get(entry.source);
              const failed = failures.has(entry);
              const tool =
                !entry.rows.length && entry.tools.length === 1
                  ? entry.tools[0]
                  : undefined;
              const ms = entry.metric?.duration_ms ?? tool?.duration;
              const status = failed
                ? "failed"
                : (entry.status ?? (tool && toolStatus(tool, active)));
              return (
                <div
                  key={entry.id}
                  className="trace-step-row border-b border-line last:border-b-0"
                >
                  <NavigationRow
                    ref={isOpen ? selectedRow : undefined}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? detailId : undefined}
                    aria-label={entry.title}
                    className="min-h-12 px-1 py-2"
                    onClick={() => select(entry)}
                  >
                    <span
                      aria-hidden
                      className={`trace-step-mark ${failed ? "bg-danger-bg text-danger-ink" : agent ? "trace-agent-mark text-subagent-purple" : "bg-info-bg text-info-ink"}`}
                    >
                      {failed ? (
                        <TriangleAlertIcon className="ui-icon-14" />
                      ) : agent ? (
                        <BotIcon className="ui-icon-14" />
                      ) : tool ? (
                        <CodeIcon className="ui-icon-14" />
                      ) : (
                        <FileIcon className="ui-icon-14" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words font-medium">
                        {entry.title}
                      </span>
                      <span
                        className={`block break-words text-ui-caption ${agent ? "text-subagent-purple" : "text-ink-mute"}`}
                      >
                        {agent
                          ? "子代理 · " +
                            (agent.file.meta?.agentType ?? agent.id)
                          : "主代理"}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-ui-caption tabular-nums text-ink-mute">
                      {status && status !== "success" && (
                        <StatusLabel status={status} />
                      )}
                      {ms != null && (
                        <span className="block">
                          {duration(ms, tool?.approx)}
                        </span>
                      )}
                    </span>
                    <ChevronRightIcon
                      aria-hidden
                      className={`ui-icon-14 shrink-0 text-ink-mute ${isOpen ? "rotate-90" : ""}`}
                    />
                  </NavigationRow>
                  {isOpen && (
                    <div
                      id={detailId}
                      className="mb-2 rounded-control border border-line bg-surface p-3"
                    >
                      {children}
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      )}
      {group.steps.length > limit && (
        <TextLink onClick={() => setLimit(limit + 100)}>显示更多步骤</TextLink>
      )}
    </>
  );
}
