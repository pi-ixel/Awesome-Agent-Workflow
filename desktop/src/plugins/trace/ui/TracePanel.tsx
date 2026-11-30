import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { TraceTarget } from "../../../contracts/trace/types.ts";
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { RefreshButton } from "../../../shared/ui/controls/RefreshButton.tsx";
import { Listbox } from "../../../shared/ui/controls.tsx";
import type { TraceService, TraceView } from "../service.ts";
import { toolLocation, type Step } from "../model/index.ts";
import { StepDetail, duration } from "./StepDetail.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { AgentView } from "./AgentView.tsx";

const tabs = [
  { value: "Trace", label: "Trace" },
  { value: "Subagent", label: "Subagent" },
  { value: "File", label: "File" },
];
export function TracePanel({
  target,
  visible,
  service,
  watch,
}: {
  target: TraceTarget & SessionTarget & { title?: string };
  visible: boolean;
  service: TraceService;
  watch: ProjectService["sessions"]["watchEvents"];
}) {
  const { cwd, sessionId, workspacePath, agentKey } = target;
  const reader = useMemo(
    () => service.open({ cwd, sessionId }),
    [service, cwd, sessionId],
  );
  const [view, setView] = useState<TraceView>(),
    [error, setError] = useState(""),
    [tab, setTab] = useState("Trace");
  const [selection, setSelection] = useState<{
      round: string;
      step?: string;
      focus?: string;
      childSource?: string;
    }>(),
    [agent, setAgent] = useState("");
  const [detailRetries] = useState(() => new Set<() => Promise<void>>());
  const generation = useRef(0);
  const activeRead = useRef<Promise<void> | undefined>(undefined);
  const refresh = useCallback((): Promise<void> => {
    if (!reader || !visible) return Promise.resolve();
    if (activeRead.current) return activeRead.current;
    const gen = generation.current;
    const current = () => gen === generation.current;
    const task = reader
      .refresh(current)
      .then((next) => {
        if (current() && next) {
          setView(next);
          setError("");
        }
      })
      .catch((error: unknown) => {
        if (current()) {
          setError(String(error));
          throw error;
        }
      })
      .finally(() => {
        if (current()) activeRead.current = undefined;
      });
    activeRead.current = task;
    return task;
  }, [reader, visible]);
  useEffect(() => {
    if (!visible) return;
    const background = () => refresh().catch(() => {});
    void background();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;
    const off = watch({ workspacePath, agentKey, sessionId }, (event) => {
      if (event.type !== "turn_ended") return;
      clearTimeout(timer);
      const token = ++sequence;
      const delays = [350, 1150, 2000];
      const schedule = (index: number) => {
        if (token !== sequence || index >= delays.length) return;
        timer = setTimeout(() => {
          void background().then(() => schedule(index + 1));
        }, delays[index]);
      };
      schedule(0);
    });
    return () => {
      generation.current++;
      sequence++;
      activeRead.current = undefined;
      off();
      clearTimeout(timer);
    };
  }, [refresh, visible, watch, workspacePath, agentKey, sessionId]);
  const m = view?.model;
  const rounds = useMemo(
    () =>
      m
        ? [
            ...m.rounds,
            ...(m.orphan.steps.length || m.agents.some((a) => !a.round)
              ? [m.orphan]
              : []),
          ]
        : [],
    [m],
  );
  const round =
    rounds.find((r) => r.id === selection?.round) ??
    m?.rounds.at(-1) ??
    rounds.at(-1);
  const step =
    m?.steps.find((s) => s.id === selection?.step) ?? round?.steps.at(-1);
  const choose = (s: Step, focus?: string, childSource?: string) => {
    setSelection({ round: s.round, step: s.id, focus, childSource });
    setTab("Trace");
  };
  const child = step?.source.startsWith("agent-")
    ? m?.agents.find((a) => a.file.name === step.source)
    : undefined;
  const totals = round?.totals;
  const steps =
    child && (round !== m?.orphan || selection?.childSource === child.file.name)
      ? child.steps
      : (round?.steps ?? []);
  const [roundLimit, setRoundLimit] = useState(100);
  const shown = rounds.slice(-roundLimit);
  if (round && !shown.includes(round)) shown.unshift(round);
  const fileList = m?.files ?? [],
    [limit, setLimit] = useState(100);
  const numbers = useMemo(
    () => new Map(m?.rounds.map((r, i) => [r.id, i + 1])),
    [m],
  );
  const roundName = (id: string) =>
    numbers.has(id) ? "第 " + numbers.get(id) + " 轮" : "未归属";
  if (!visible) return null;
  return (
    <section
      aria-label="轨迹"
      className="@container/trace flex h-full min-h-0 flex-col bg-base text-ink"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-2">
        <SegmentedControl
          tabs
          groupLabel="轨迹视图"
          value={tab}
          options={tabs}
          onChange={setTab}
        />
        <span
          data-hint={sessionId}
          className="ml-auto truncate text-ui-caption text-ink-mute"
        >
          {target.title || sessionId}
        </span>
        <RefreshButton
          onRefresh={async () => {
            await refresh();
            await Promise.all(Array.from(detailRetries, (retry) => retry()));
          }}
          label="刷新轨迹"
        />
      </header>
      {view && !view.missing && !view.model.hasMetrics && (
        <p className="px-3 pt-2 text-ui-caption text-ink-mute">
          本地轨迹 · 此会话没有观测指标文件
        </p>
      )}
      {view?.partial && (
        <p role="status" className="px-3 py-2 text-ui-sm text-warn-ink">
          部分轨迹可用，有记录缺损或达到读取上限。
        </p>
      )}
      {error || !reader || !view || view.missing ? (
        <p role="status" className="p-3 text-ui-sm text-ink-mute">
          {error ||
            (!reader
              ? "当前环境无法读取本机轨迹。"
              : !view
                ? "正在读取轨迹…"
                : "尚未找到本会话的轨迹文件。")}
        </p>
      ) : (
        m && (
          <div className="min-h-0 flex-1 overflow-auto">
            {tab === "Trace" && (
              <div className="grid min-h-full @min-[36rem]/trace:grid-cols-[minmax(10rem,26%)_minmax(0,1fr)]">
                <aside className="border-b border-line bg-surface p-2 @min-[36rem]/trace:border-r">
                  <div className="space-y-2 @min-[36rem]/trace:hidden">
                    <Listbox
                      label="选择轮次"
                      value={round?.id ?? ""}
                      options={shown.map((r) => ({
                        value: r.id,
                        label: roundName(r.id) + " · " + r.title,
                      }))}
                      onChange={(id) => setSelection({ round: id })}
                    />
                    {steps.length > 0 && (
                      <Listbox
                        label="选择步骤"
                        value={step?.id ?? ""}
                        options={steps.map((s, i) => ({
                          value: s.id,
                          label: "步骤 " + (i + 1) + " · " + s.title,
                        }))}
                        onChange={(id) => {
                          const s = steps.find((v) => v.id === id);
                          if (s) choose(s, undefined, selection?.childSource);
                        }}
                      />
                    )}
                  </div>
                  <div className="hidden space-y-1 @min-[36rem]/trace:block">
                    {shown
                      .slice()
                      .reverse()
                      .map((r) => (
                        <div key={r.id}>
                          <NavigationRow
                            layout="tree"
                            aria-expanded={round === r}
                            className="w-full truncate rounded-control p-2 text-left text-ui-sm font-medium hover:bg-raised"
                            onClick={() => setSelection({ round: r.id })}
                          >
                            {roundName(r.id)} · {r.title}
                          </NavigationRow>
                          {round === r &&
                            steps.map((s, i) => (
                              <NavigationRow
                                layout="tree"
                                key={s.id}
                                aria-current={step === s}
                                className="block w-full truncate rounded-control p-1.5 pl-4 text-left text-ui-sm hover:bg-raised aria-current:bg-raised"
                                onClick={() =>
                                  choose(s, undefined, selection?.childSource)
                                }
                              >
                                {i + 1} · {s.title}
                              </NavigationRow>
                            ))}
                        </div>
                      ))}
                  </div>
                  {roundLimit < rounds.length && (
                    <TextLink
                      className="p-2 text-ui-sm underline"
                      onClick={() => setRoundLimit((n) => n + 100)}
                    >
                      显示更早轮次
                    </TextLink>
                  )}
                </aside>
                <section className="min-w-0">
                  <p className="px-3 pt-3 text-ui-caption text-ink-mute">
                    {round ? roundName(round.id) : "暂无轮次"}{" "}
                    {totals
                      ? " · 主代理本轮 Token " +
                        totals.input.toLocaleString() +
                        " 入 / " +
                        totals.output.toLocaleString() +
                        " 出"
                      : ""}
                    {round?.compressed ? " · 上下文已压缩" : ""}{" "}
                    {step?.source.startsWith("agent-") ? " · 子代理" : ""}
                  </p>
                  {round &&
                    m.agents
                      .filter((a) => (a.round ?? "") === round.id)
                      .map((a) => (
                        <TextLink
                          key={a.id}
                          className="mx-3 text-ui-sm underline"
                          onClick={() => {
                            setAgent(a.id);
                            setTab("Subagent");
                          }}
                        >
                          子代理 · {a.file.meta?.agentType ?? a.id}
                        </TextLink>
                      ))}
                  <StepDetail
                    key={JSON.stringify([
                      step?.id,
                      round?.id,
                      selection?.focus,
                    ])}
                    user={child ? child.user : round?.user}
                    step={step}
                    reader={reader}
                    retries={detailRetries}
                    focus={selection?.focus}
                    onAgent={(id) => {
                      setAgent(id);
                      setTab("Subagent");
                    }}
                  />
                </section>
              </div>
            )}
            {tab === "Subagent" && (
              <AgentView
                model={m}
                selected={agent}
                select={setAgent}
                go={(s) => choose(s, undefined, s.source)}
              />
            )}
            {tab === "File" && (
              <section className="p-3">
                <h3 className="text-ui-base font-semibold">
                  全部文件 {new Set(fileList.map((f) => f.path)).size}
                </h3>
                {fileList.length === 0 ? (
                  <p className="py-2 text-ui-sm text-ink-mute">
                    暂无文件操作记录。
                  </p>
                ) : (
                  <div className="overflow-auto">
                    <table className="w-full text-left text-ui-sm">
                      <thead>
                        <tr>
                          {[
                            "时间",
                            "操作",
                            "文件",
                            "变更行",
                            "读取量",
                            "耗时",
                            "轨迹步骤",
                          ].map((h) => (
                            <th
                              key={h}
                              className="whitespace-nowrap p-2 font-medium"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {fileList.slice(0, limit).map((f) => {
                          const t = f.tool,
                            b = t.result?.block;
                          return (
                            <tr
                              key={
                                f.step.id +
                                ":" +
                                t.ref.row.at +
                                ":" +
                                t.block.index
                              }
                              className="border-t border-line hover:bg-surface"
                              onClick={() => choose(f.step, toolLocation(t))}
                            >
                              <td className="whitespace-nowrap p-2">
                                {t.ref.row.timestamp
                                  ? new Date(
                                      t.ref.row.timestamp,
                                    ).toLocaleTimeString()
                                  : "—"}
                              </td>
                              <td className="whitespace-nowrap">
                                <span
                                  className={
                                    b?.is_error
                                      ? "text-danger-ink"
                                      : f.op === "读取"
                                        ? "text-info-ink"
                                        : f.op === "修改"
                                          ? "text-warn-ink"
                                          : "text-ok-ink"
                                  }
                                >
                                  {f.op}
                                </span>
                                {b?.is_error
                                  ? " · 失败"
                                  : !b
                                    ? " · 未见结果"
                                    : ""}
                              </td>
                              <td className="break-all p-2">{f.path}</td>
                              <td className="whitespace-nowrap">
                                {b?.added != null
                                  ? "+" + b.added + " −" + b.removed
                                  : "—"}
                              </td>
                              <td>
                                {f.op === "读取" && b?.bytes != null
                                  ? (b.bytes / 1024).toFixed(1) + " KB"
                                  : "—"}
                              </td>
                              <td className="whitespace-nowrap">
                                {duration(t.duration, t.approx)}
                              </td>
                              <td>
                                <TextLink
                                  className="whitespace-nowrap p-1 text-ui-sm underline"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    choose(f.step, toolLocation(t));
                                  }}
                                >
                                  {roundName(f.step.round)} · 步骤{" "}
                                  {1 +
                                    (f.step.source === "main"
                                      ? (rounds.find(
                                          (r) => r.id === f.step.round,
                                        )?.steps ?? [])
                                      : (m.agents.find(
                                          (a) => a.file.name === f.step.source,
                                        )?.steps ?? [])
                                    ).indexOf(f.step)}
                                </TextLink>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {limit < fileList.length && (
                      <TextLink
                        className="p-2 text-ui-sm underline"
                        onClick={() => setLimit((n) => n + 100)}
                      >
                        显示更多操作
                      </TextLink>
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
        )
      )}
    </section>
  );
}
