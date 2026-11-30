import { useState, type Dispatch, type SetStateAction } from "react";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import type { InspectorRound } from "../model/inspector.ts";
import type { Agent, Step } from "../model/index.ts";
import { duration } from "./StepDetail.tsx";
import { StatusLabel } from "./TraceStatus.tsx";

export function RoundTimeline({
  group,
  agents,
  selected,
  choose,
}: {
  group: InspectorRound;
  agents: Map<string, Agent>;
  selected?: Step;
  choose: (step: Step) => void;
}) {
  const [limit, setLimit] = useState(100);
  const { round, label, steps, start, end } = group;
  const span = end >= start ? end - start : undefined;
  return (
    <section
      className="overflow-hidden rounded-panel border border-line bg-surface"
      data-trace-round={round.id}
    >
      <header className="flex flex-wrap items-center gap-2 bg-raised/40 px-3 py-2">
        <h4 className="min-w-0 flex-1 truncate font-medium">
          {label} · {round.title}
        </h4>
        <span className="text-ui-caption text-ink-mute">
          {steps.length} 个步骤 · 执行跨度 {span == null ? "—" : duration(span)}
        </span>
      </header>
      {!steps.length && <p className="p-3 text-ink-mute">没有执行步骤记录。</p>}
      {steps.slice(0, limit).map((s) => {
        const agent = agents.get(s.source),
          ms = s.metric?.duration_ms;
        const total =
          s.usage?.input_tokens != null && s.usage.output_tokens != null
            ? s.usage.input_tokens + s.usage.output_tokens
            : undefined;
        return (
          <NavigationRow
            key={s.id}
            aria-current={s === selected}
            onClick={() => choose(s)}
            className="trace-lane border-t border-line px-3 py-2.5"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{s.title}</span>
              <span className="text-ui-caption text-ink-mute">
                {agent && (agent.file.meta?.agentType ?? agent.id) + " · "}
                {total == null ? "—" : total.toLocaleString()} tokens
              </span>
            </span>
            <span className="relative min-w-0">
              {s.start != null &&
              Number.isFinite(s.start) &&
              ms != null &&
              ms >= 0 &&
              span != null ? (
                <span className="block h-2 rounded-pill bg-raised">
                  <span
                    className={`absolute h-2 min-w-px rounded-pill ${s.status === "failed" ? "bg-danger-ink" : "bg-info-ink"}`}
                    style={{
                      left: (100 * (s.start - start)) / (span || 1) + "%",
                      width: (100 * ms) / (span || 1) + "%",
                    }}
                  />
                </span>
              ) : (
                <small className="text-ui-caption text-ink-mute">
                  时间未记录
                </small>
              )}
            </span>
            <span className="text-right text-ui-caption tabular-nums">
              {s.status && <StatusLabel status={s.status} compact />}{" "}
              {ms == null ? "—" : duration(ms)}
            </span>
          </NavigationRow>
        );
      })}
      {steps.length > limit && (
        <TextLink onClick={() => setLimit(limit + 100)}>显示更多步骤</TextLink>
      )}
    </section>
  );
}
const columns = [
  ["index", "轮次 / 用户提问"],
  ["count", "步骤"],
  ["elapsed", "模型耗时"],
  ["input", "输入 Token"],
  ["rate", "缓存命中"],
  ["output", "输出 Token"],
] as const;
type SortKey = (typeof columns)[number][0];
const percent = (rate: number | undefined) =>
  rate == null ? "—" : (rate * 100).toFixed(1) + "%";
interface TokenOptions {
  key: SortKey;
  desc: boolean;
  limit: number;
}
export const initialTokenOptions: TokenOptions = {
  key: "index",
  desc: false,
  limit: 100,
};
export function TokenAnalysis({
  groups,
  jump,
  partial,
  options: sort,
  setOptions,
}: {
  groups: InspectorRound[];
  jump: (g: InspectorRound) => void;
  partial: boolean;
  options: TokenOptions;
  setOptions: Dispatch<SetStateAction<TokenOptions>>;
}) {
  const limit = sort.limit;
  const known = groups.filter((g) => g.totals),
    cache = known.filter((g) => g.cached != null),
    timed = groups.filter((g) => g.elapsed != null);
  const denominator = cache.reduce((n, g) => n + g.totals!.input, 0);
  const rate = denominator
    ? cache.reduce((n, g) => n + g.cached!, 0) / denominator
    : undefined;
  const numbered = groups.filter((g) => g.round.id);
  const summary = [
    [
      "累计输入 Token",
      known.length
        ? known.reduce((n, g) => n + g.totals!.input, 0).toLocaleString()
        : "—",
    ],
    [
      "累计输出 Token",
      known.length
        ? known.reduce((n, g) => n + g.totals!.output, 0).toLocaleString()
        : "—",
    ],
    ["缓存命中率", percent(rate), cache.length + " 个分组有记录"],
    [
      "累计模型耗时",
      timed.length ? duration(timed.reduce((n, g) => n + g.elapsed!, 0)) : "—",
      timed.length + " 个分组有记录",
    ],
  ];
  const rows = groups
    .map((g, index) => ({
      g,
      index,
      count: g.steps.length,
      elapsed: g.elapsed,
      input: g.totals?.input,
      output: g.totals?.output,
      rate:
        g.cached != null && g.totals?.input
          ? g.cached / g.totals.input
          : undefined,
    }))
    .sort((a, b) => {
      const x = a[sort.key],
        y = b[sort.key];
      if (x == null) return y == null ? 0 : 1;
      if (y == null) return -1;
      return (x - y) * (sort.desc ? -1 : 1);
    });
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-ui-xl font-semibold">Token 与缓存命中分析</h3>
        <p className="text-ui-caption text-ink-mute">
          {partial ? "可见记录 · " : ""}用量已统计{" "}
          {numbered.filter((g) => g.totals).length}/{numbered.length} 轮
          {known.some((g) => !g.round.id) ? " · 含未归属用量" : ""}
        </p>
      </header>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-line bg-line @min-[48rem]/trace:grid-cols-4">
        {summary.map(([k, v, note]) => (
          <div key={k} className="bg-surface px-4 py-3">
            <dt className="text-ui-caption text-ink-mute">{k}</dt>
            <dd
              className={`text-ui-xl font-semibold tabular-nums ${k === "缓存命中率" ? "text-ok-ink" : ""}`}
            >
              {v}
            </dd>
            {note && <dd className="text-ui-caption text-ink-mute">{note}</dd>}
          </div>
        ))}
      </dl>
      <div className="overflow-x-auto rounded-panel border border-line bg-surface">
        <table className="w-full whitespace-nowrap text-right text-ui-sm tabular-nums">
          <thead className="bg-raised/40">
            <tr>
              {columns.map(([key, name]) => (
                <th
                  key={key}
                  aria-sort={
                    key === sort.key
                      ? sort.desc
                        ? "descending"
                        : "ascending"
                      : "none"
                  }
                  className="px-2 py-2 font-medium text-ink-mute first:text-left"
                >
                  <TextLink
                    onClick={() =>
                      setOptions({
                        ...sort,
                        key,
                        desc: key === sort.key ? !sort.desc : key !== "index",
                      })
                    }
                  >
                    {name} {key === sort.key ? (sort.desc ? "↓" : "↑") : "↕"}
                  </TextLink>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows
              .slice(0, limit)
              .map(({ g, count, elapsed, input, output, rate: r }) => (
                <tr
                  key={g.round.id}
                  className="border-t border-line hover:bg-raised"
                  onClick={() => jump(g)}
                >
                  <td className="max-w-64 truncate p-2 text-left">
                    <TextLink
                      onClick={(e) => {
                        e.stopPropagation();
                        jump(g);
                      }}
                    >
                      {g.label} · {g.round.title}
                    </TextLink>
                  </td>
                  {[
                    count,
                    elapsed == null ? "—" : duration(elapsed),
                    input?.toLocaleString() ?? "—",
                    percent(r),
                    output?.toLocaleString() ?? "—",
                  ].map((v, i) => (
                    <td key={i} className="p-2">
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <TextLink onClick={() => setOptions({ ...sort, limit: limit + 100 })}>
          显示更多轮次
        </TextLink>
      )}
    </div>
  );
}
