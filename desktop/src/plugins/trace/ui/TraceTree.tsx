import { useId, useMemo, useState } from "react";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import {
  BotIcon,
  CodeIcon,
  ChevronRightIcon,
} from "../../../shared/ui/icons.tsx";
import type { Step, Agent } from "../model/index.ts";
import type { InspectorRound } from "../model/inspector.ts";
import { statusText } from "./TraceStatus.tsx";
import { duration } from "./StepDetail.tsx";

export function TraceTree({
  groups,
  agents,
  selected,
  step,
  choose,
  jump,
}: {
  groups: InspectorRound[];
  agents: Map<string, Agent>;
  selected?: InspectorRound;
  step?: Step;
  choose: (s: Step) => void;
  jump: (g: InspectorRound) => void;
}) {
  const treeId = useId();
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all"),
    [limit, setLimit] = useState(100);
  const [expanded, setExpanded] = useState(() => new Set<string>()),
    [limits, setLimits] = useState<Record<string, number>>({});
  const search = query.trim().toLocaleLowerCase();
  const matches = useMemo(
    () =>
      groups
        .map((g) => {
          const roundHit = (g.label + " " + g.round.title)
            .toLocaleLowerCase()
            .includes(search);
          const steps = g.steps.filter((s) => {
            const agent = agents.get(s.source);
            return (
              (filter === "all" || agent) &&
              (roundHit ||
                [
                  s.title,
                  agent?.id,
                  agent?.file.meta?.agentType,
                  ...s.tools.map((t) => t.block.name),
                ]
                  .join(" ")
                  .toLocaleLowerCase()
                  .includes(search))
            );
          });
          return {
            g,
            steps,
            show: steps.length > 0 || (filter === "all" && roundHit),
          };
        })
        .filter((x) => x.show),
    [groups, search, filter, agents],
  );
  return (
    <>
      <div className="trace-search space-y-2 border-b border-line px-2.5 py-3">
        <PageFilterSearch
          compact
          label="搜索轨迹"
          placeholder="搜索轮次、步骤或工具…"
          value={query}
          onChange={setQuery}
          className="w-full"
        />
        <SegmentedControl
          fullWidth
          groupLabel="筛选步骤"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "全部" },
            { value: "child", label: "子代理" },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1.5">
        {matches
          .filter(({ g }, i) => i < limit || g === selected || !g.round.id)
          .map(({ g, steps }) => {
            const id = g.round.id,
              open = !!search || expanded.has(id);
            const span = g.end >= g.start ? duration(g.end - g.start) : "—";
            const branchId = treeId + "-" + id,
              shown = limits[id] ?? 100;
            return (
              <div key={id}>
                <NavigationRow
                  layout="tree"
                  aria-expanded={steps.length ? open : undefined}
                  aria-controls={steps.length ? branchId : undefined}
                  aria-description={"轮次耗时 " + span}
                  aria-label={g.label + " · " + g.round.title}
                  onClick={() => {
                    if (steps.length)
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      });
                    if (!steps.length) jump(g);
                  }}
                >
                  <ChevronRightIcon
                    className={`ui-icon-12 shrink-0 text-ink-faint ${treeChevronClass} ${open ? "rotate-90" : ""}`}
                  />
                  <span
                    className="min-w-0 flex-1 truncate font-semibold"
                    data-hint={g.round.title}
                  >
                    {g.label} · {g.round.title}
                  </span>
                  <span className="shrink-0 text-ui-caption tabular-nums text-ink-mute">
                    {span}
                  </span>
                </NavigationRow>
                {steps.length > 0 && (
                  <TreeBranch open={open} id={branchId}>
                    <div className="mb-1 ml-3 border-l border-line pl-1.5">
                      {steps
                        .filter((s, i) => i < shown || s === step)
                        .map((s) => {
                          const tool =
                            !s.rows.length && s.tools.length === 1
                              ? s.tools[0]
                              : undefined;
                          const ms = s.metric?.duration_ms ?? tool?.duration;
                          const status = s.status ?? tool?.status;
                          return (
                            <NavigationRow
                              layout="tree"
                              key={s.id}
                              className="trace-leaf"
                              data-status={status}
                              aria-description={status && statusText(status)}
                              title={[s.title, status && statusText(status)]
                                .filter(Boolean)
                                .join(" · ")}
                              aria-current={s === step}
                              onClick={() => choose(s)}
                            >
                              {!agents.has(s.source) && (
                                <CodeIcon className="ui-icon-14 shrink-0 text-ink-faint" />
                              )}
                              {agents.has(s.source) && (
                                <span
                                  className="inline-flex shrink-0 items-center text-info-ink"
                                  data-hint={
                                    agents.get(s.source)?.file.meta
                                      ?.agentType ?? agents.get(s.source)?.id
                                  }
                                >
                                  <BotIcon className="ui-icon-14" />
                                </span>
                              )}
                              <span
                                className={`min-w-0 flex-1 truncate ${s === step ? "text-info-ink" : ""}`}
                                data-hint={s.title}
                              >
                                {g.numbers.get(s.id)} · {s.title}
                              </span>
                              <span className="shrink-0 text-ui-caption tabular-nums text-ink-mute">
                                {ms == null ? "—" : duration(ms, tool?.approx)}
                              </span>
                            </NavigationRow>
                          );
                        })}
                      {steps.length > shown && (
                        <TextLink
                          onClick={() =>
                            setLimits({ ...limits, [id]: shown + 100 })
                          }
                        >
                          显示更多步骤
                        </TextLink>
                      )}
                    </div>
                  </TreeBranch>
                )}
              </div>
            );
          })}
        {!matches.length && (
          <p className="p-2 text-ui-sm text-ink-mute">没有匹配的步骤。</p>
        )}
        {matches.length > limit && (
          <TextLink className="p-2" onClick={() => setLimit(limit + 100)}>
            显示更多轮次
          </TextLink>
        )}
      </div>
      <p className="flex justify-between border-t border-line px-3 py-2 text-ui-caption text-ink-mute">
        <span>轮次 ↑</span>
        <span>共 {groups.filter((g) => g.round.id).length} 轮</span>
      </p>
    </>
  );
}
