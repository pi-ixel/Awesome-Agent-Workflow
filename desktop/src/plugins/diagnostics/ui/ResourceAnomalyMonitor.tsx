import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { ActionButton, keyboardFocusClass } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActivityIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import type {
  DiagnosticsReader,
  ResourceAnomaly,
  ResourceAnomalySeverity,
  ResourceAnomalySummary,
  ResourceOverview,
} from "../types.ts";

export const ANOMALIES_CHANGED_EVENT = "aaw://resource-anomalies-changed";

const BAR_BUTTON_CLASS = `relative flex shrink-0 items-center justify-center rounded-control text-ink transition-colors hover:bg-hover hover:text-ink ${keyboardFocusClass}`;

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

function formatDuration(secs: number): string {
  if (secs >= 3600) return `${Math.floor(secs / 3600)} 小时 ${Math.floor((secs % 3600) / 60)} 分钟`;
  if (secs >= 60) return `${Math.floor(secs / 60)} 分钟`;
  return `${secs} 秒`;
}

interface AnomalyPresentation {
  readonly title: string;
  readonly heroValue: string;
  readonly heroUnit: string;
  readonly heroBaseline: string;
  readonly heroTone: "danger" | "warn" | "neutral";
  readonly impact: string;
  readonly reason: string;
  readonly ignoreLabel: string;
  readonly killLabel: string;
  readonly killTone: "danger" | "primary";
}

export function presentAnomaly(item: ResourceAnomaly): AnomalyPresentation {
  switch (item.kind) {
    case "handle_spike": {
      const ratePart =
        item.handleRatePerSec && item.handleRatePerSec >= 100
          ? `增速约 +${formatNumber(item.handleRatePerSec)}/秒`
          : `已持续 ${formatDuration(item.durationSecs)}`;
      const hostPart =
        item.hostHandleCount && item.hostHandleCount > 0
          ? ` · 宿主机当前总计 ${formatNumber(item.hostHandleCount)}`
          : "";
      return {
        title: "文件句柄异常偏高",
        heroValue: formatNumber(item.handleCount),
        heroUnit: "个句柄",
        heroBaseline: `（${ratePart}${hostPart}）`,
        heroTone: "danger",
        impact: "继续增长可能导致会议软件、浏览器等其他程序自检报错或无法打开新文件。",
        reason: "该子进程正在持续打开大量文件/系统句柄，建议确认其命令范围是否超出项目目录。",
        ignoreLabel: "忽略",
        killLabel: "终止该命令",
        killTone: "danger",
      };
    }
    case "process_burst":
      return {
        title: "子进程数量激增",
        heroValue: String(item.childCount),
        heroUnit: "个活跃子进程",
        heroBaseline: `（已持续 ${formatDuration(item.durationSecs)}）`,
        heroTone: "danger",
        impact: "疑似脚本循环或并发失控派生大量子进程，可能迅速拖慢系统响应。",
        reason: `当前会话进程树下同时存活 ${item.childCount} 个子进程，已超出常规并发范围。`,
        ignoreLabel: "忽略",
        killLabel: "终止该进程树",
        killTone: "danger",
      };
    case "memory_pressure": {
      const totalPart =
        item.hostMemoryTotalBytes && item.hostMemoryTotalBytes > 0
          ? `占本机内存 ${Math.round((item.memoryBytes / item.hostMemoryTotalBytes) * 100)}%`
          : "";
      const availPart =
        item.hostMemoryTotalBytes &&
        item.hostMemoryAvailBytes !== null &&
        item.hostMemoryTotalBytes > 0
          ? ` · 剩余可用 ${Math.round((item.hostMemoryAvailBytes / item.hostMemoryTotalBytes) * 100)}%`
          : "";
      return {
        title: "内存占用过高",
        heroValue: formatBytes(item.memoryBytes),
        heroUnit: "内存占用",
        heroBaseline: totalPart ? `（${totalPart}${availPart}）` : `（已持续 ${formatDuration(item.durationSecs)}）`,
        heroTone: "warn",
        impact: "持续高位占用可能导致系统卡顿，或引发其他应用异常退出。",
        reason: `该会话进程树已连续 ${formatDuration(item.durationSecs)} 维持高内存占用。`,
        ignoreLabel: "忽略",
        killLabel: "终止高占用进程",
        killTone: "danger",
      };
    }
    case "idle_orphan_process": {
      const idleText = item.idleSecs ? formatDuration(item.idleSecs) : "15 分钟以上";
      return {
        title: "后台子进程闲置未退出",
        heroValue: formatBytes(item.memoryBytes),
        heroUnit: "残留占用",
        heroBaseline: `（会话已空闲 ${idleText} · ${item.childCount} 个子进程）`,
        heroTone: "warn",
        impact: "对话轮次已结束，但子进程仍在后台驻留，可能持续占用内存或本地端口。",
        reason: "未检测到活跃对话，若这是你主动保留的调试服务，可直接忽略。",
        ignoreLabel: "保留并忽略",
        killLabel: "清理该进程",
        killTone: "primary",
      };
    }
  }
}

interface MonitorState {
  readonly supported: boolean;
  readonly count: number;
  readonly severity: ResourceAnomalySeverity | null;
  readonly revision: number;
  readonly overview: ResourceOverview | null;
  readonly open: boolean;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string;
  readonly anomalies: readonly ResourceAnomaly[];
  readonly index: number;
}

export function createResourceAnomalyMonitor(
  reader: Pick<
    DiagnosticsReader,
    "isNative" | "anomalies" | "ignoreAnomaly" | "killDescendant"
  >,
  openDiagnostics: () => void,
) {
  const store = createStore<MonitorState>(() => ({
    supported: false,
    count: 0,
    severity: null,
    revision: 0,
    overview: null,
    open: false,
    loading: false,
    busy: false,
    error: "",
    anomalies: [],
    index: 0,
  }));

  let disposed = false;
  let unlisten: (() => void) | undefined;

  async function loadSnapshot(openAfter = false): Promise<void> {
    if (disposed || !reader.isNative() || !reader.anomalies) return;
    if (openAfter) {
      store.setState({ open: true, loading: true, error: "" });
    }
    try {
      const snapshot = await reader.anomalies();
      if (disposed) return;
      if (!snapshot.supported) {
        // Non-Windows platforms automatically disable this feature.
        store.setState({
          supported: false,
          count: 0,
          severity: null,
          revision: 0,
          overview: null,
          open: false,
          loading: false,
          anomalies: [],
          index: 0,
        });
        unlisten?.();
        unlisten = undefined;
        return;
      }
      store.setState((prev) => ({
        supported: true,
        count: snapshot.anomalies.length,
        severity: snapshot.severity ?? null,
        revision: snapshot.revision,
        overview: snapshot.overview ?? null,
        loading: false,
        anomalies: snapshot.anomalies,
        index: Math.min(prev.index, Math.max(0, snapshot.anomalies.length - 1)),
      }));
    } catch (error) {
      if (disposed) return;
      store.setState({
        loading: false,
        error: openAfter ? `无法读取运行环境状态：${String(error)}` : "",
      });
    }
  }

  function handleSummaryEvent(summary: ResourceAnomalySummary | null | undefined): void {
    if (disposed) return;
    if (!summary?.supported) {
      store.setState({
        supported: false,
        count: 0,
        severity: null,
        revision: 0,
        overview: null,
        open: false,
        anomalies: [],
      });
      return;
    }
    const prev = store.getState();
    // Never auto-open the modal; update indicator state, and refresh in-place if already open.
    store.setState({
      supported: true,
      count: summary.count,
      severity: summary.severity ?? null,
    });
    if (prev.open && !prev.busy && summary.revision !== prev.revision) {
      void loadSnapshot(false);
    }
  }

  function start(): () => void {
    if (!reader.isNative()) return () => {};
    void (async () => {
      await loadSnapshot(false);
      if (disposed || !store.getState().supported) return;
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        const stop = await listen<ResourceAnomalySummary>(
          ANOMALIES_CHANGED_EVENT,
          (event) => handleSummaryEvent(event.payload),
        );
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      } catch {
        // Non-Tauri or test environments gracefully stay silent.
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
      unlisten = undefined;
    };
  }

  function closeModal(): void {
    if (store.getState().busy) return;
    store.setState({ open: false, error: "" });
  }

  async function ignoreCurrent(): Promise<void> {
    const state = store.getState();
    const current = state.anomalies[state.index];
    if (!current || state.busy || !reader.ignoreAnomaly) return;
    store.setState({ busy: true, error: "" });
    try {
      await reader.ignoreAnomaly(current.primaryPid, current.primaryBirth);
      if (disposed) return;
      await loadSnapshot(false);
      if (disposed) return;
      store.setState((prev) => ({
        busy: false,
        open: prev.anomalies.length > 0,
      }));
    } catch (error) {
      if (disposed) return;
      store.setState({ busy: false, error: `忽略失败：${String(error)}` });
    }
  }

  async function killCurrent(): Promise<void> {
    const state = store.getState();
    const current = state.anomalies[state.index];
    if (!current || !current.killable || state.busy || !reader.killDescendant) return;
    store.setState({ busy: true, error: "" });
    try {
      await reader.killDescendant(
        current.handle,
        current.primaryPid,
        current.primaryBirth,
      );
      if (disposed) return;
      await loadSnapshot(false);
      if (disposed) return;
      store.setState((prev) => ({
        busy: false,
        open: prev.anomalies.length > 0,
      }));
    } catch (error) {
      if (disposed) return;
      store.setState({ busy: false, error: `终止进程失败：${String(error)}` });
    }
  }

  function Indicator() {
    const supported = useStore(store, (s) => s.supported);
    const count = useStore(store, (s) => s.count);
    const severity = useStore(store, (s) => s.severity);
    const hint = hintTooltipProps("性能监控");
    // Disabled on non-Windows / non-native; always-on on Windows with optional red/yellow dot.
    if (!supported) return null;
    const dotClass =
      severity === "danger"
        ? "bg-danger"
        : severity === "warn"
          ? "bg-warn"
          : null;
    return (
      <IconButton
        type="button"
        data-testid="resource-anomaly-indicator"
        aria-label="性能监控"
        {...hint}
        onClick={() => void loadSnapshot(true)}
        className={BAR_BUTTON_CLASS}
      >
        <ActivityIcon className="ui-icon-16" />
        {count > 0 && dotClass && (
          <span
            aria-hidden="true"
            data-testid="resource-anomaly-dot"
            data-severity={severity ?? undefined}
            className={`pointer-events-none absolute right-0.5 bottom-0.5 h-1.5 w-1.5 rounded-full ${dotClass} ring-[1.5px] ring-base`}
          />
        )}
      </IconButton>
    );
  }

  function Modal() {
    const open = useStore(store, (s) => s.open);
    const loading = useStore(store, (s) => s.loading);
    const busy = useStore(store, (s) => s.busy);
    const error = useStore(store, (s) => s.error);
    const anomalies = useStore(store, (s) => s.anomalies);
    const overview = useStore(store, (s) => s.overview);
    const index = useStore(store, (s) => s.index);

    if (!open) return null;

    const current = anomalies[index];
    const presentation = current ? presentAnomaly(current) : null;
    const toneClass =
      presentation?.heroTone === "danger"
        ? "text-danger-ink"
        : presentation?.heroTone === "warn"
          ? "text-warn-ink"
          : "text-ink";

    const hostMemText =
      overview?.host.memoryTotalBytes && overview.host.memoryAvailBytes != null
        ? `本机剩余 ${formatBytes(overview.host.memoryAvailBytes)} / ${formatBytes(overview.host.memoryTotalBytes)}`
        : "本机内存采样中";
    const hostHandleText =
      overview?.host.totalHandles != null
        ? `宿主机总计 ${formatNumber(overview.host.totalHandles)}`
        : "宿主机句柄采样中";

    return (
      <ModalShell label="性能监控" onDismiss={closeModal}>
        <div className="flex flex-col gap-4 p-5">
          {/* Tier 1: Core Fact (Title + Hero Figure + Impact) */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-ui-lg font-semibold text-ink">
                {loading
                  ? "正在读取运行指标…"
                  : presentation
                    ? presentation.title
                    : "运行环境正常"}
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {anomalies.length > 1 && (
                <div className="mr-1 flex items-center gap-1 text-ui-caption text-ink-mute tabular-nums">
                  <button
                    type="button"
                    disabled={index <= 0}
                    onClick={() => store.setState({ index: Math.max(0, index - 1) })}
                    className="rounded px-1.5 py-0.5 hover:bg-hover disabled:opacity-35"
                    aria-label="上一条异常"
                  >
                    ‹
                  </button>
                  <span>
                    {index + 1} / {anomalies.length}
                  </span>
                  <button
                    type="button"
                    disabled={index >= anomalies.length - 1}
                    onClick={() =>
                      store.setState({
                        index: Math.min(anomalies.length - 1, index + 1),
                      })
                    }
                    className="rounded px-1.5 py-0.5 hover:bg-hover disabled:opacity-35"
                    aria-label="下一条异常"
                  >
                    ›
                  </button>
                </div>
              )}
              <IconButton
                type="button"
                aria-label="关闭"
                onClick={closeModal}
                disabled={busy}
                className="text-ink-mute hover:bg-hover hover:text-ink"
              >
                <XIcon className="ui-icon-16" />
              </IconButton>
            </div>
          </div>

          {!loading && current && presentation ? (
            <>
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className={`font-mono text-2xl font-bold tracking-tight tabular-nums ${toneClass}`}>
                    {presentation.heroValue}
                  </span>
                  <span className="text-sm font-medium text-ink-soft">
                    {presentation.heroUnit}
                  </span>
                  <span className="text-xs text-ink-mute">
                    {presentation.heroBaseline}
                  </span>
                </div>
                <p className="text-sm leading-relaxed text-ink-soft">
                  {presentation.impact}
                </p>
              </div>

              {/* Tier 2: Culprit & Evidence (Single unified block) */}
              <div className="flex flex-col gap-2 rounded-control border border-line bg-base/70 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-ink">
                    Agent · 句柄 {current.handle}
                    <span className="ml-1.5 font-normal text-ink-mute">
                      {current.primaryName}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      closeModal();
                      openDiagnostics();
                    }}
                    className="shrink-0 text-xs text-info hover:underline"
                  >
                    打开诊断 ↗
                  </button>
                </div>

                <div className="rounded bg-base px-2.5 py-2 font-mono text-xs break-all text-ink">
                  {current.commandLine ?? current.primaryName}
                </div>

                <p className="text-xs leading-relaxed text-ink-mute">
                  {presentation.reason}
                </p>

                {current.processes.length > 0 && (
                  <Disclosure
                    key={current.id}
                    defaultOpen={false}
                    layout="row"
                    className="border-t border-line pt-1.5"
                    summary={`查看进程明细（PID ${current.primaryPid} · 共 ${current.processes.length} 项）`}
                  >
                    <div className="flex flex-col gap-1 pt-1 font-mono text-ui-caption">
                      {current.processes.map((proc) => (
                        <div
                          key={proc.pid}
                          className={`flex items-center justify-between gap-2 ${
                            proc.pid === current.primaryPid
                              ? "text-ink"
                              : "text-ink-mute"
                          }`}
                        >
                          <span className="truncate">
                            {proc.name} ({proc.pid})
                            {proc.isRoot ? " [宿主]" : ""}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {proc.handleCount != null
                              ? `${formatNumber(proc.handleCount)} FD`
                              : "—"}
                            {" · "}
                            {proc.memoryBytes != null
                              ? formatBytes(proc.memoryBytes)
                              : "—"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </Disclosure>
                )}
              </div>
            </>
          ) : !loading ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm leading-relaxed text-ink-soft">
                当前未检测到资源异常，所有 Agent 托管进程均处于正常基线内。
              </p>
              {overview && (
                <div className="grid grid-cols-3 gap-2">
                  <div className="flex flex-col gap-0.5 rounded-control border border-line bg-base/70 px-3 py-2.5">
                    <span className="text-ui-caption text-ink-mute">Agent 句柄</span>
                    <span className="font-mono text-base font-semibold text-ink tabular-nums">
                      {formatNumber(overview.totalHandles)}
                    </span>
                    <span className="text-ui-caption text-ink-faint">
                      {hostHandleText}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 rounded-control border border-line bg-base/70 px-3 py-2.5">
                    <span className="text-ui-caption text-ink-mute">Agent 内存</span>
                    <span className="font-mono text-base font-semibold text-ink tabular-nums">
                      {formatBytes(overview.totalMemoryBytes)}
                    </span>
                    <span className="text-ui-caption text-ink-faint">
                      {hostMemText}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 rounded-control border border-line bg-base/70 px-3 py-2.5">
                    <span className="text-ui-caption text-ink-mute">托管进程</span>
                    <span className="font-mono text-base font-semibold text-ink tabular-nums">
                      {overview.processCount} 个
                    </span>
                    <span className="text-ui-caption text-ink-faint">
                      {overview.agentCount} 个活跃会话
                    </span>
                  </div>
                </div>
              )}
              {overview?.desktopMemoryBytes != null && (
                <div className="flex items-center justify-between text-xs text-ink-mute">
                  <span>
                    Desktop 自身：{formatBytes(overview.desktopMemoryBytes)}
                    {overview.desktopHandles != null
                      ? ` · ${formatNumber(overview.desktopHandles)} 句柄`
                      : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      closeModal();
                      openDiagnostics();
                    }}
                    className="text-xs text-info hover:underline"
                  >
                    打开诊断 ↗
                  </button>
                </div>
              )}
            </div>
          ) : null}

          {error && (
            <p role="alert" className="text-xs text-danger-ink">
              {error}
            </p>
          )}

          {/* Tier 3: Decision Footer */}
          <div className="flex flex-wrap justify-end gap-2">
            {current && presentation ? (
              <>
                <ActionButton
                  tone="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void ignoreCurrent()}
                  className="px-3 py-1.5 text-sm whitespace-nowrap"
                >
                  {presentation.ignoreLabel}
                </ActionButton>
                {current.killable && (
                  <ActionButton
                    tone={presentation.killTone}
                    type="button"
                    disabled={busy}
                    onClick={() => void killCurrent()}
                    className="px-3 py-1.5 text-sm whitespace-nowrap"
                  >
                    {busy ? "正在处理…" : presentation.killLabel}
                  </ActionButton>
                )}
              </>
            ) : (
              <ActionButton
                tone="secondary"
                type="button"
                onClick={closeModal}
                className="px-3 py-1.5 text-sm whitespace-nowrap"
              >
                关闭
              </ActionButton>
            )}
          </div>
        </div>
      </ModalShell>
    );
  }

  return {
    Indicator,
    Modal,
    start,
    store,
    handleSummaryEvent,
    loadSnapshot,
    ignoreCurrent,
    killCurrent,
  };
}
