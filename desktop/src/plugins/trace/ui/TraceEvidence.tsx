import { useMemo, useState } from "react";
import { BotIcon } from "../../../shared/ui/icons.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import type { Step, TraceModel } from "../model/index.ts";
import { AgentView } from "./AgentView.tsx";
import { Fold } from "./StepDetail.tsx";
import { TraceFiles } from "./TraceFiles.tsx";

const scopes = [
  { value: "round", label: "本轮" },
  { value: "session", label: "整个会话" },
];

export function TraceEvidence({
  model,
  round,
  roundName,
  active,
  isChrys,
  choose,
  focusedAgent,
}: {
  model: TraceModel;
  round: string;
  roundName: (id: string) => string;
  active?: ReadonlySet<string>;
  isChrys: boolean;
  choose: (step: Step, focus?: string) => void;
  focusedAgent?: string;
}) {
  const [scope, setScope] = useState(focusedAgent ? "session" : "round");
  const [selectedAgent, setSelectedAgent] = useState(focusedAgent ?? "");
  const [limit, setLimit] = useState(100);
  const isSession = scope === "session";
  const agents = useMemo(
    () =>
      model.agents.flatMap((agent) => {
        const label = agent.file.meta?.agentType ?? agent.id;
        const steps: (Step | undefined)[] = agent.steps.length
          ? agent.steps
          : [undefined];
        return steps.map((step) => ({
          agent,
          step,
          label,
          round: (step ? step.round : agent.round) ?? "",
        }));
      }),
    [model.agents],
  );
  const primaryFiles = model.files.filter(({ step }) =>
    isSession ? step.round : step.round === round,
  );
  const primaryAgents = agents.filter((entry) =>
    isSession ? entry.round : entry.round === round,
  );
  const orphanFiles = isSession
    ? model.files.filter(({ step }) => !step.round)
    : [];
  const orphanAgents = isSession ? agents.filter((entry) => !entry.round) : [];
  const agentRows = (items: typeof agents) => (
    <>
      {items.slice(0, limit).map(({ agent, step, label, round: owner }) =>
        step ? (
          <NavigationRow
            key={step.id}
            onClick={() => choose(step)}
            className="border-b border-line"
          >
            <BotIcon
              aria-hidden
              className="ui-icon-14 shrink-0 text-subagent-purple"
            />
            <span
              className="min-w-0 flex-1 truncate"
              data-hint={label + " · " + step.title}
            >
              {label} · {step.title}
            </span>
            {isSession && (
              <span className="shrink-0 text-ui-caption text-ink-mute">
                {roundName(owner)}
              </span>
            )}
          </NavigationRow>
        ) : (
          <Fold key={agent.id} title={label + " · 未记录步骤"}>
            {agent.file.meta?.description && (
              <p>{agent.file.meta.description}</p>
            )}
            <p className="text-ink-mute">
              可在「子代理泳道与上下文」中查看已记录的执行时间。
            </p>
          </Fold>
        ),
      )}
      {items.length > limit && (
        <TextLink onClick={() => setLimit(limit + 100)}>
          显示更多子代理步骤
        </TextLink>
      )}
    </>
  );
  return (
    <div className="space-y-3">
      <SegmentedControl
        groupLabel="文件与子代理范围"
        value={scope}
        onChange={(value) => {
          setScope(value);
          setLimit(100);
        }}
        options={scopes}
      />
      <TraceFiles
        key={scope}
        files={primaryFiles}
        active={active}
        isChrys={isChrys}
        choose={choose}
        roundName={isSession ? roundName : undefined}
      />
      <section aria-label="子代理" className="space-y-1">
        <h4 className="px-2 font-medium">子代理</h4>
        {primaryAgents.length ? (
          agentRows(primaryAgents)
        ) : (
          <p className="px-2 text-ink-mute">暂无关联的子代理记录。</p>
        )}
      </section>
      {isSession && (orphanFiles.length > 0 || orphanAgents.length > 0) && (
        <Fold title="未归属" section>
          {orphanFiles.length > 0 && (
            <TraceFiles
              files={orphanFiles}
              active={active}
              isChrys={isChrys}
              choose={choose}
            />
          )}
          {agentRows(orphanAgents)}
        </Fold>
      )}
      {model.agents.length > 0 && (
        <Fold title="子代理泳道与上下文" initial={!!focusedAgent} section>
          <AgentView
            model={model}
            selected={selectedAgent}
            select={setSelectedAgent}
            go={choose}
          />
        </Fold>
      )}
    </div>
  );
}
