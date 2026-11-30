import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TraceReader } from "../service.ts";
import type { Step, TraceModel } from "../model/index.ts";
import { inspectRounds, type InspectorRound } from "../model/inspector.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { ArrowLeftIcon, ArrowRightIcon } from "../../../shared/ui/icons.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { StatusLabel } from "./TraceStatus.tsx";
import { TraceTree } from "./TraceTree.tsx";
import {
  RoundTimeline,
  TokenAnalysis,
  initialTokenOptions,
} from "./TraceAnalysis.tsx";
import { StepDetail } from "./StepDetail.tsx";
import { AgentView } from "./AgentView.tsx";
import { TraceFiles } from "./TraceFiles.tsx";
export type TraceTab = "steps" | "timeline" | "tokens";

export function TraceInspector({
  model,
  reader,
  agentId,
  active,
  retries,
  tab,
  setTab,
  partial,
}: {
  model: TraceModel;
  reader: TraceReader;
  agentId: string;
  active?: ReadonlySet<string>;
  retries: Set<() => Promise<void>>;
  tab: TraceTab;
  setTab: (t: TraceTab) => void;
  partial: boolean;
}) {
  const groups = useMemo(
    () => inspectRounds(model, agentId === "chrys"),
    [model, agentId],
  );
  const agents = useMemo(
    () => new Map(model.agents.map((a) => [a.file.name, a])),
    [model],
  );
  const byRound = useMemo(
    () => new Map(groups.map((g) => [g.round.id, g])),
    [groups],
  );
  const ordered = useMemo(() => groups.flatMap((g) => g.steps), [groups]);
  const [selection, select] = useState<{
    round: string;
    step?: string;
    focus?: string;
  }>();
  const group =
    (selection && byRound.get(selection.round)) ??
    (groups.at(-1)?.round.id ? groups.at(-1) : groups.at(-2)) ??
    groups.at(-1);
  const step =
      group?.steps.find((s) => s.id === selection?.step) ?? group?.steps.at(-1),
    child = step && agents.get(step.source);
  const pos = step ? ordered.indexOf(step) : -1;
  const remembered = useRef(new Map<string, string>()),
    pane = useRef<HTMLDivElement>(null),
    scroll = useRef({ steps: 0, timeline: 0, tokens: 0 });
  const [drawer, setDrawer] = useState(false),
    [files, setFiles] = useState(false),
    [agent, setAgent] = useState(""),
    [agentOpen, setAgentOpen] = useState(false);
  const [tokenOptions, setTokenOptions] = useState(initialTokenOptions);
  const [timelineLimit, setTimelineLimit] = useState(100);
  const targetRound = useRef<string | undefined>(undefined);
  const [timelineAnchor, setTimelineAnchor] = useState<string>();
  const drawerButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const p = pane.current;
    if (!p) return;
    const target = targetRound.current;
    if (tab === "timeline" && target != null) {
      const node = Array.from(
        p.querySelectorAll<HTMLElement>("[data-trace-round]"),
      ).find((n) => n.dataset.traceRound === target);
      if (node)
        p.scrollTop +=
          node.getBoundingClientRect().top - p.getBoundingClientRect().top;
      targetRound.current = undefined;
    } else p.scrollTop = scroll.current[tab];
  }, [tab, selection]);
  useLayoutEffect(() => {
    if (step) remembered.current.set(step.round, step.id);
  }, [step]);
  const choose = (s: Step, focus?: string) => {
    scroll.current.steps = 0;
    select({ round: s.round, step: s.id, focus });
    setDrawer(false);
    setFiles(false);
    setTab("steps");
  };
  const jump = (g: InspectorRound) => {
    const s =
      g.steps.find((x) => x.id === remembered.current.get(g.round.id)) ??
      g.steps[0];
    if (s) choose(s);
    else {
      scroll.current.steps = 0;
      select({ round: g.round.id });
      setFiles(false);
      setDrawer(false);
      setTab("steps");
    }
  };
  const toTimeline = () => {
    targetRound.current = group?.round.id;
    setTimelineAnchor(group?.round.id);
    setTab("timeline");
  };
  const stepNumber = (s: Step) => byRound.get(s.round)?.numbers.get(s.id) ?? 0;
  const narrowClose = () => {
    setDrawer(false);
    drawerButton.current?.focus();
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col @min-[40rem]/trace:flex-row">
      <ActionButton
        ref={drawerButton}
        tone="ghost"
        size="compact"
        className="m-1 self-start @min-[40rem]/trace:hidden"
        aria-expanded={drawer}
        aria-label="选择轮次和步骤"
        onClick={() => setDrawer(!drawer)}
      >
        {group?.label ?? "轮次"}
        {step && " · 步骤 " + stepNumber(step) + "/" + group?.steps.length} ⌄
      </ActionButton>
      {drawer && (
        <ActionButton
          tone="ghost"
          aria-label="关闭轮次树"
          className="absolute inset-0 z-10 bg-overlay-shade/30 @min-[40rem]/trace:hidden"
          onClick={narrowClose}
        />
      )}
      <aside
        data-glass-layer={drawer ? "floating" : "chrome"}
        aria-label="轨迹轮次树"
        onKeyDown={(e) => {
          if (e.key === "Escape") narrowClose();
        }}
        className={`${drawer ? "absolute inset-y-0 left-0 z-20 flex w-4/5 max-w-72" : "hidden"} min-h-0 flex-col border-r border-line bg-surface @min-[40rem]/trace:static @min-[40rem]/trace:flex @min-[40rem]/trace:w-[clamp(12.5rem,24%,16.375rem)] @min-[40rem]/trace:shrink-0`}
      >
        <TraceTree
          groups={groups}
          agents={agents}
          selected={group}
          step={step}
          choose={choose}
          jump={jump}
        />
      </aside>
      <div
        key={tab}
        ref={pane}
        onScroll={(e) => {
          scroll.current[tab] = e.currentTarget.scrollTop;
        }}
        className="trace-canvas min-h-0 min-w-0 flex-1 overflow-auto px-3 py-4 @min-[40rem]/trace:px-[clamp(1rem,3cqw,2.5rem)] @min-[40rem]/trace:pt-6 @min-[40rem]/trace:pb-8"
      >
        <div className="mx-auto max-w-[52.5rem] space-y-3 text-ui-sm">
          {tab === "steps" && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-ui-caption text-ink-mute">
                <span>
                  {group?.label ?? "暂无轮次"}
                  {step &&
                    " · 步骤 " + stepNumber(step) + "/" + group?.steps.length}
                  {child && " · " + (child.file.meta?.agentType ?? child.id)}
                  {group?.round.compressed && " · 上下文已压缩"}
                </span>
                {step?.status && <StatusLabel status={step.status} />}
                <div className="ml-auto flex gap-1">
                  <IconButton
                    appearance="toolbar"
                    iconSize="standard"
                    aria-label="上一步"
                    className="flex items-center justify-center rounded-control border border-line bg-surface disabled:opacity-40"
                    disabled={pos <= 0}
                    onClick={() => choose(ordered[pos - 1]!)}
                  >
                    <ArrowLeftIcon />
                  </IconButton>
                  <IconButton
                    appearance="toolbar"
                    iconSize="standard"
                    aria-label="下一步"
                    className="flex items-center justify-center rounded-control border border-line bg-surface disabled:opacity-40"
                    disabled={pos < 0 || pos >= ordered.length - 1}
                    onClick={() => choose(ordered[pos + 1]!)}
                  >
                    <ArrowRightIcon />
                  </IconButton>
                </div>
              </div>
              {group &&
                agentId === "chrys" &&
                group.round.user &&
                !group.steps.length &&
                !model.agents.some((a) => a.round === group.round.id) && (
                  <p className="text-ink-mute">
                    这轮只保存了对话，没有执行步骤记录。
                  </p>
                )}
              <StepDetail
                key={JSON.stringify([
                  step?.id,
                  group?.round.id,
                  selection?.focus,
                ])}
                user={group?.round.user}
                childUser={child?.user}
                step={step}
                reader={reader}
                retries={retries}
                replies={child ? undefined : group?.round.replies}
                focus={selection?.focus}
                active={active}
                onTimeline={toTimeline}
                isChrys={agentId === "chrys"}
                onAgent={(id) => {
                  setAgent(id);
                  setAgentOpen(true);
                  toTimeline();
                }}
              />
              <TextLink aria-expanded={files} onClick={() => setFiles(!files)}>
                按文件查看
              </TextLink>
              {files && (
                <TraceFiles
                  model={model}
                  active={active}
                  agentId={agentId}
                  choose={choose}
                  stepNumber={stepNumber}
                  roundName={(id) => byRound.get(id)?.label ?? "未归属"}
                />
              )}
            </>
          )}
          {tab === "timeline" && (
            <>
              <h3 className="text-ui-xl font-semibold">轮次执行时间线</h3>
              {groups
                .filter(
                  (g, i) => i < timelineLimit || g.round.id === timelineAnchor,
                )
                .map((g) => (
                  <RoundTimeline
                    key={g.round.id}
                    group={g}
                    agents={agents}
                    selected={step}
                    choose={choose}
                  />
                ))}
              {groups.length > timelineLimit && (
                <TextLink onClick={() => setTimelineLimit(timelineLimit + 100)}>
                  显示更多轮次
                </TextLink>
              )}
              <TextLink
                aria-expanded={agentOpen}
                onClick={() => setAgentOpen(!agentOpen)}
              >
                子代理泳道与上下文
              </TextLink>
              {agentOpen && (
                <AgentView
                  model={model}
                  selected={agent}
                  select={setAgent}
                  go={choose}
                />
              )}
            </>
          )}
          {tab === "tokens" && (
            <TokenAnalysis
              groups={groups}
              jump={jump}
              partial={partial}
              options={tokenOptions}
              setOptions={setTokenOptions}
            />
          )}
        </div>
      </div>
    </div>
  );
}
