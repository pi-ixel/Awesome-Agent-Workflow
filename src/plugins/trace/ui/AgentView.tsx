import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { useState } from "react";
import { Metrics, duration } from "./StepDetail.tsx";
import { tokenTotals, type TraceModel, type Step } from "../model/index.ts";

import { StatusLabel } from "./TraceStatus.tsx";

export function AgentView({
  model,
  selected,
  select,
  go,
}: {
  model: TraceModel;
  selected: string;
  select: (id: string) => void;
  go: (s: Step) => void;
}) {
  const [point, setPoint] = useState("");
  if (!model.agents.length)
    return (
      <p className="p-3 text-ui-sm text-ink-mute">本会话未找到子代理记录。</p>
    );
  const children = model.agents.flatMap((a) => a.steps),
    tokens = children.length ? tokenTotals(children)?.total : 0,
    total = tokenTotals(model.steps)?.total;
  const selectedAgent = model.agents.find((a) => a.id === selected),
    depths = model.agents.map((a) => a.file.meta?.nestedAgentDepth);
  const lanes = [
    {
      label: "主代理",
      id: "",
      spans: model.rounds.map((r) => ({
        start: r.started ?? NaN,
        end: r.ended ?? NaN,
      })),
    },
    ...model.agents.map((a) => ({
      label: a.file.meta?.agentType ?? a.id,
      id: a.id,
      spans: [
        {
          start: a.file.meta?.startTime ?? NaN,
          end: a.file.meta?.endTime ?? NaN,
        },
      ],
    })),
  ];
  const spans = lanes
    .flatMap((l) => l.spans)
    .filter(
      (s) =>
        Number.isFinite(s.start) && Number.isFinite(s.end) && s.end >= s.start,
    );
  const validSpans = new Set(spans);
  const first = spans.reduce((v, s) => Math.min(v, s.start), Infinity),
    last = spans.reduce((v, s) => Math.max(v, s.end), -Infinity),
    range = Math.max(1, last - first);
  const trend = model.rounds.slice(-200),
    firstTurn = model.rounds.length - trend.length,
    chosen = trend.find((r) => r.id === point) ?? trend.at(-1);
  return (
    <div className="space-y-3 p-3 text-ui-sm">
      <Metrics
        items={[
          ["子代理实例", String(model.agents.length)],
          [
            "最大嵌套深度",
            depths.every((d) => d != null)
              ? String(Math.max(0, ...depths.map(Number)))
              : "未知",
          ],
          [
            "Token 占比",
            tokens != null && total
              ? Math.round((tokens / total) * 100) + "%"
              : "未知",
          ],
          [
            "工具错误",
            String(
              children
                .flatMap((s) => s.tools)
                .filter(
                  (t) => t.status === "failed" || t.result?.block.is_error,
                ).length,
            ),
          ],
        ]}
      />
      <h3 className="font-semibold">执行时序</h3>
      {Number.isFinite(first) && (
        <p className="text-ui-caption text-ink-mute">
          {new Date(first).toLocaleTimeString()} —{" "}
          {new Date(last).toLocaleTimeString()}
        </p>
      )}
      {lanes.map((l) => (
        <div
          key={l.id}
          className="grid grid-cols-[minmax(5rem,25%)_1fr] items-center gap-2"
        >
          {l.id ? (
            <TextLink
              className="truncate text-left text-ui-sm underline"
              onClick={() => select(l.id)}
            >
              {l.label}
            </TextLink>
          ) : (
            <span>{l.label}</span>
          )}
          <div className="relative min-h-5 rounded-control bg-surface">
            {l.spans
              .filter((s) => validSpans.has(s))
              .map((s, i) => (
                <TextLink
                  aria-label={l.label + " · " + duration(s.end - s.start)}
                  disabled={!l.id}
                  key={i}
                  onClick={() => select(l.id)}
                  style={{
                    left: ((s.start - first) / range) * 100 + "%",
                    width: ((s.end - s.start) / range) * 100 + "%",
                  }}
                  className="absolute inset-y-1 min-w-px rounded-control bg-ink-mute"
                />
              ))}
            {!l.spans.some((s) => validSpans.has(s)) && (
              <small className="text-ui-caption text-ink-mute">时间未知</small>
            )}
          </div>
        </div>
      ))}
      {selectedAgent && (
        <section className="rounded-control border border-line p-2">
          <strong>
            {selectedAgent.file.meta?.description ?? selectedAgent.id}
          </strong>
          {selectedAgent.status ? (
            <StatusLabel status={selectedAgent.status} />
          ) : (
            selectedAgent.file.meta?.status && (
              <p>{selectedAgent.file.meta.status}</p>
            )
          )}
          {!selectedAgent.steps.length && (
            <p className="text-ink-mute">未找到子代理步骤</p>
          )}
          {selectedAgent.steps.map((s, i) => (
            <TextLink
              className="block text-left text-ui-sm underline"
              key={s.id}
              onClick={() => go(s)}
            >
              步骤 {i + 1} · {s.title}
            </TextLink>
          ))}
        </section>
      )}
      <h3 className="font-semibold">每轮上下文占用</h3>
      {trend.some((r) => r.context != null) ? (
        <>
          <div
            className="relative my-2 h-24 border-b border-line"
            aria-label="逐轮上下文占用，缺测留空"
          >
            <span className="absolute top-0 text-ui-caption text-ink-mute">
              100%
            </span>
            <span className="absolute bottom-0 text-ui-caption text-ink-mute">
              0%
            </span>
            {trend.map((r, i) => {
              const x = ((i + 0.5) / trend.length) * 100,
                y = r.context,
                prev = trend[i - 1]?.context;
              return (
                <div key={r.id}>
                  {r.compressed && (
                    <span
                      style={{ left: x + "%" }}
                      className="absolute inset-y-0 border-l border-dashed border-line-strong"
                    />
                  )}
                  {y != null && (
                    <TextLink
                      aria-label={
                        "第 " + (firstTurn + i + 1) + " 轮 " + y + "%"
                      }
                      className="absolute z-10 min-h-5 min-w-5 -translate-x-1/2 translate-y-1/2 rounded-pill after:absolute after:inset-1.5 after:rounded-pill after:bg-ink"
                      style={{
                        left: x + "%",
                        bottom: Math.min(100, Math.max(0, y)) + "%",
                      }}
                      onClick={() => setPoint(r.id)}
                    />
                  )}
                  {y != null && prev != null && (
                    <div
                      className="pointer-events-none absolute inset-0 bg-ink-mute"
                      style={{
                        clipPath:
                          "polygon(" +
                          [
                            x - 100 / trend.length + "% " + (100 - prev) + "%",
                            x + "% " + (100 - y) + "%",
                            x + "% " + (101 - y) + "%",
                            x - 100 / trend.length + "% " + (101 - prev) + "%",
                          ].join(",") +
                          ")",
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <p className="text-ui-caption text-ink-mute">
            第 {firstTurn + 1}–{model.rounds.length} 轮 · 当前选中第{" "}
            {firstTurn + trend.findIndex((r) => r === chosen) + 1} 轮 ·{" "}
            {chosen?.context != null ? chosen.context + "%" : "未知"}{" "}
            {chosen?.compressed ? " · 上下文已压缩" : ""}
          </p>
        </>
      ) : (
        <p className="text-ink-mute">没有可确认的上下文占用记录。</p>
      )}
    </div>
  );
}
