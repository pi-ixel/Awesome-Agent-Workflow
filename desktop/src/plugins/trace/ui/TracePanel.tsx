import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { TraceTarget } from "../../../contracts/trace/types.ts";
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { ActivityIcon } from "../../../shared/ui/icons.tsx";
import { RefreshButton } from "../../../shared/ui/controls/RefreshButton.tsx";
import type { TraceService, TraceView } from "../service.ts";
import { TraceInspector, type TraceTab } from "./TraceInspector.tsx";

import "./inspector.css";

const tabs = [
  { value: "steps", label: "步骤详情" },
  { value: "timeline", label: "轮次时间线" },
  { value: "tokens", label: "Token 分析" },
] as const;
export function TracePanel({
  target,
  visible,
  service,
  watch,
  active,
}: {
  active?: ReadonlySet<string>;
  target: TraceTarget & SessionTarget & { title?: string };
  visible: boolean;
  service: TraceService;
  watch: ProjectService["sessions"]["watchEvents"];
}) {
  const { cwd, sessionId, workspacePath, agentKey, agentId } = target;
  const reader = useMemo(
    () => service.open({ cwd, sessionId, agentId }),
    [service, cwd, sessionId, agentId],
  );
  const [view, setView] = useState<TraceView>(),
    [error, setError] = useState(""),
    [tab, setTab] = useState<TraceTab>("steps");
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
  return (
    <section
      aria-label="轨迹"
      hidden={!visible}
      className={`trace-inspector @container/trace h-full min-h-0 flex-col bg-base text-ink ${visible ? "flex" : "hidden"}`}
    >
      <header
        data-glass-layer="chrome"
        className="trace-toolbar grid shrink-0 items-center gap-2 border-b border-line bg-surface px-3 @min-[40rem]/trace:px-4"
      >
        <span
          className="hidden items-center gap-2 text-ui-base font-semibold @min-[40rem]/trace:flex"
          data-hint={target.title || sessionId}
        >
          <ActivityIcon className="ui-icon-16 text-info-ink" />
          Agent Trace
        </span>
        <SegmentedControl
          appearance="quiet"
          tabs
          groupLabel="轨迹视图"
          value={tab}
          options={tabs}
          onChange={setTab}
        />
        <div className="justify-self-end">
          <RefreshButton
            onRefresh={async () => {
              await refresh();
              await Promise.all(Array.from(detailRetries, (retry) => retry()));
            }}
            label="刷新轨迹"
          />
        </div>
      </header>
      {agentId !== "chrys" &&
        view &&
        !view.missing &&
        !view.model.hasMetrics && (
          <p className="px-3 pt-2 text-ui-caption text-ink-mute">
            本地轨迹 · 此会话没有观测指标文件
          </p>
        )}
      {view?.partial && (
        <p role="status" className="px-3 py-2 text-ui-sm text-warn-ink">
          部分轨迹可用，有记录缺损或达到读取上限。
        </p>
      )}
      {error && view && !view.missing && (
        <p role="status" className="px-3 py-2 text-ui-sm text-warn-ink">
          {error}
        </p>
      )}
      {!reader || !view || view.missing ? (
        <p role="status" className="p-3 text-ui-sm text-ink-mute">
          {error ||
            (!reader
              ? "当前环境无法读取本机轨迹。"
              : !view
                ? "正在读取轨迹…"
                : "尚未找到本会话的轨迹文件。")}
        </p>
      ) : (
        <TraceInspector
          model={view.model}
          reader={reader}
          agentId={agentId ?? "codeagent"}
          active={active}
          retries={detailRetries}
          tab={tab}
          setTab={setTab}
          partial={view.partial}
        />
      )}
    </section>
  );
}
