import { useId, useMemo, useState } from "react";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { BotIcon, SearchIcon } from "../../../shared/ui/icons.tsx";
import type { Agent, Step } from "../model/index.ts";
import type { InspectorRound } from "../model/inspector.ts";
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
  choose: (step: Step) => void;
  jump: (group: InspectorRound) => void;
}) {
  const searchId = useId();
  const [isSearchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(100);
  const [stepLimits, setStepLimits] = useState<Record<string, number>>({});
  const search = query.trim().toLocaleLowerCase();
  const isFiltering = isSearchOpen && (!!search || filter === "child");
  const matches = useMemo(() => {
    if (!isFiltering) return groups.map((group) => ({ group, steps: [] }));
    return groups.flatMap((group) => {
      const roundHit = (group.label + " " + group.round.title)
        .toLocaleLowerCase()
        .includes(search);
      const steps = group.steps.filter((candidate) => {
        const agent = agents.get(candidate.source);
        return (
          (filter === "all" || agent) &&
          (roundHit ||
            [
              candidate.title,
              agent?.id,
              agent?.file.meta?.agentType,
              ...candidate.tools.map((tool) => tool.block.name),
            ]
              .join(" ")
              .toLocaleLowerCase()
              .includes(search))
        );
      });
      return steps.length || (roundHit && filter === "all")
        ? [{ group, steps }]
        : [];
    });
  }, [agents, filter, groups, isFiltering, search]);
  return (
    <>
      <div className="flex items-center gap-2 px-3 pt-2 text-ui-caption text-ink-mute">
        <span className="flex-1 font-semibold">会话轮次</span>
        <span className="tabular-nums">
          {groups.filter((group) => group.round.id).length}
        </span>
        <IconButton
          appearance="toolbar"
          iconSize="compact"
          aria-label="搜索轨迹"
          data-hint="搜索轨迹"
          aria-expanded={isSearchOpen}
          aria-controls={searchId}
          onClick={() => setSearchOpen(!isSearchOpen)}
        >
          <SearchIcon />
        </IconButton>
      </div>
      {isSearchOpen && (
        <div id={searchId} className="space-y-2 border-b border-line px-2 py-2">
          <PageFilterSearch
            compact
            label="搜索轮次、步骤或工具"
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
      )}
      <div className="min-h-0 flex-1 space-y-0.5 overflow-auto px-2 py-2">
        {matches
          .filter(
            ({ group }, index) =>
              index < limit || group === selected || !group.round.id,
          )
          .map(({ group, steps }) => {
            const id = group.round.id;
            const shown = stepLimits[id] ?? 100;
            const span =
              group.end >= group.start
                ? duration(group.end - group.start)
                : "—";
            const title = id
              ? group.label + " · " + group.round.title
              : "未归属";
            return (
              <div key={id}>
                <NavigationRow
                  aria-label={title}
                  aria-description={
                    "记录跨度 " +
                    span +
                    (group.failedSteps.length ? "，含失败步骤" : "")
                  }
                  aria-current={group === selected}
                  onClick={() => jump(group)}
                  className={group === selected ? "text-info-ink" : undefined}
                >
                  {id && (
                    <span
                      aria-hidden
                      className="w-6 shrink-0 text-ui-caption tabular-nums text-ink-mute"
                    >
                      {String(
                        group.round.number ?? groups.indexOf(group) + 1,
                      ).padStart(2, "0")}
                    </span>
                  )}
                  <span
                    className="min-w-0 flex-1 truncate"
                    data-hint={group.round.title}
                  >
                    {id ? group.round.title : title}
                  </span>
                  {group.failedSteps.length > 0 && (
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-pill bg-danger-ink"
                    />
                  )}
                </NavigationRow>
                {steps.length > 0 && (
                  <div className="ml-4 border-l border-line pl-1">
                    {steps
                      .filter(
                        (candidate, index) =>
                          index < shown || candidate === step,
                      )
                      .map((candidate) => (
                        <NavigationRow
                          key={candidate.id}
                          layout="tree"
                          aria-current={candidate === step}
                          onClick={() => choose(candidate)}
                        >
                          {agents.has(candidate.source) && (
                            <BotIcon
                              aria-hidden
                              className="ui-icon-14 shrink-0 text-subagent-purple"
                            />
                          )}
                          <span
                            className="truncate"
                            data-hint={candidate.title}
                          >
                            {candidate.title}
                          </span>
                        </NavigationRow>
                      ))}
                    {steps.length > shown && (
                      <TextLink
                        onClick={() =>
                          setStepLimits({ ...stepLimits, [id]: shown + 100 })
                        }
                      >
                        显示更多步骤
                      </TextLink>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        {!matches.length && (
          <p className="p-2 text-ink-mute">没有匹配的步骤。</p>
        )}
        {matches.length > limit && (
          <TextLink className="px-2 py-1" onClick={() => setLimit(limit + 100)}>
            显示更多轮次
          </TextLink>
        )}
      </div>
    </>
  );
}
