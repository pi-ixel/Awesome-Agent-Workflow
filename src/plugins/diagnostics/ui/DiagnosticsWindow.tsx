import { sessionCatalog } from "./sessionPresentation.ts";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton, Checkbox, Listbox } from "../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { StorageView } from "./StorageView.tsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  SessionDot,
  SessionFilter,
  type SessionSelection,
} from "./SessionFilter.tsx";
import { createPortal } from "react-dom";
import type {
  DiagnosticRecord,
  DiagnosticsReader,
  DiagnosticsSnapshot,
  DiagnosticsStatus,
  ResourceSnapshot,
} from "../types.ts";
import { BrandMark } from "../../../shared/ui/BrandMark.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { usePointerFocusReturn } from "../../../shared/ui/controls/usePointerFocusReturn.ts";
import { ConnectionReport, type ProbeFeedback } from "./ConnectionReport.tsx";
import { ResourceReport } from "./ResourceReport.tsx";
import { useCaptureHealth } from "./useCaptureHealth.ts";

const inputClass = `${fieldSurfaceClass} px-2 py-1.5 text-ui-sm`;
const pressFeedback =
  "[&_button:enabled:active]:translate-y-px [&_button:enabled:active]:brightness-90 [&_summary:active]:brightness-90 [&_button:focus-visible]:keyboard-focus-marker";
const PROBE_FEEDBACK_TIMEOUT_MS = 15_000;

function focusedSession(snapshot: DiagnosticsSnapshot | null) {
  const active = snapshot?.data.runtime?.find((entry) => entry.isActive);
  return active?.diagnosticScope && active.sessionId
    ? { scope: active.diagnosticScope, sessionId: active.sessionId }
    : undefined;
}

export function DiagnosticsWindow({
  reader,
}: {
  readonly reader: DiagnosticsReader;
}) {
  usePointerFocusReturn();
  const { isStale, stalled, dropped, unconfirmed } = useCaptureHealth(
    reader.subscribeCaptureHealth,
  );
  const [records, setRecords] = useState<DiagnosticRecord[]>([]);
  const [tab, setTab] = useState("logs");
  const [level, setLevel] = useState("");
  const [channel, setChannel] = useState("");
  const [showAcpRaw, setShowAcpRaw] = useState(false);
  const [text, setText] = useState("");
  const [since, setSince] = useState("");
  const [status, setStatus] = useState<DiagnosticsStatus | null>(null);
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [resources, setResources] = useState<ResourceSnapshot | null>(null);
  const [readError, setReadError] = useState("");
  const [togglingDebug, setTogglingDebug] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{
    text: string;
    error?: boolean;
  }>();
  const [probeFeedback, setProbeFeedback] = useState(
    new Map<string, ProbeFeedback>(),
  );
  const [raw, setRaw] = useState<{
    id: number;
    text: string;
    error: string;
    loading: boolean;
  } | null>(null);
  const rawRequest = useRef(0);
  async function showRaw(id: number) {
    const request = ++rawRequest.current;
    setHover(null);
    setRaw({ id, text: "", error: "", loading: true });
    try {
      const text = await reader.raw(id);
      setRaw((current) =>
        current?.id === id && rawRequest.current === request
          ? { id, text, error: "", loading: false }
          : current,
      );
    } catch (error) {
      setRaw((current) =>
        current?.id === id && rawRequest.current === request
          ? { id, text: "", error: String(error), loading: false }
          : current,
      );
    }
  }
  const [hover, setHover] = useState<{
    row: DiagnosticRecord;
    anchor: HTMLElement;
    left: number;
    top: number;
    width: number;
  } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const detailsPanel = useRef<HTMLDivElement>(null);
  const shouldFocusDetails = useRef(false);
  const isRestoringDetailsFocus = useRef(false);
  const keepDetails = () => clearTimeout(hoverTimer.current);
  const hideDetails = () => {
    keepDetails();
    hoverTimer.current = setTimeout(() => setHover(null), 180);
  };
  const closeDetails = () => {
    keepDetails();
    setHover(null);
    if (!hover?.anchor.isConnected) return;
    isRestoringDetailsFocus.current = true;
    hover.anchor.focus({ preventScroll: true });
    isRestoringDetailsFocus.current = false;
  };
  const showDetails = (
    row: DiagnosticRecord,
    element: HTMLElement,
    focus = false,
  ) => {
    if (isRestoringDetailsFocus.current) return;
    keepDetails();
    shouldFocusDetails.current = focus;
    const rect = element.getBoundingClientRect();
    const width = Math.min(720, window.innerWidth - 32);
    setHover({
      row,
      anchor: element,
      width,
      left: Math.max(16, Math.min(rect.left, window.innerWidth - width - 16)),
      top: Math.max(
        16,
        Math.min(
          rect.bottom + 4,
          window.innerHeight - Math.min(360, window.innerHeight - 32) - 16,
        ),
      ),
    });
  };
  useLayoutEffect(() => {
    if (!hover || !shouldFocusDetails.current) return;
    shouldFocusDetails.current = false;
    detailsPanel.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, [hover]);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const [hasOlder, setHasOlder] = useState(true);
  const inspecting = useRef(false);
  useEffect(() => {
    inspecting.current = hover !== null;
  }, [hover]);
  const list = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  useLayoutEffect(() => {
    const viewport = list.current;
    if (viewport && followTail.current && !inspecting.current) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [records, tab]);
  const generation = useRef(0);
  const [selected, setSelected] = useState<SessionSelection>();
  const [catalogRecords, setCatalogRecords] = useState<
    Pick<DiagnosticRecord, "context">[]
  >([]);
  const sessions = useMemo(
    () => sessionCatalog(snapshot, [...catalogRecords, ...records]),
    [snapshot, catalogRecords, records],
  );
  function selectSession(id: SessionSelection) {
    followTail.current = true;
    if (selected === undefined)
      setCatalogRecords(
        records.map(({ context }) => ({
          context: {
            sessionId: context.sessionId,
            connectionId: context.connectionId,
          },
        })),
      );
    if (id === undefined) setCatalogRecords([]);
    setSelected(id);
  }
  const includeAcpRaw =
    showAcpRaw || channel.toLowerCase().includes("acp-raw");
  const query = {
    ...(selected === null
      ? { publicOnly: true }
      : selected
        ? {
            sessionId: selected,
            connectionIds: [
              ...(sessions.get(selected)?.connections ?? []),
            ].sort(),
          }
        : {}),
    level,
    channel,
    ...(includeAcpRaw ? {} : { excludeChannels: ["acp-raw"] }),
    text,
    since: since ? new Date(since).getTime() : undefined,
  };
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    if (!reader.isNative()) {
      return;
    }
    let stopped = false;
    let busy = false;
    const syncProbeFeedback = (state?: DiagnosticsSnapshot | null) => {
      const connections = state?.data.connections;
      const now = Date.now();
      setProbeFeedback((previous) => {
        let next: Map<string, ProbeFeedback> | undefined;
        for (const [id, feedback] of previous) {
          const connection = connections?.find((item) => item.id === id);
          if (
            (connections && !connection) ||
            (connection?.probe && connection.probe.at >= feedback.startedAt)
          ) {
            (next ??= new Map(previous)).delete(id);
          } else if (
            feedback.pending &&
            now - feedback.startedAt >= PROBE_FEEDBACK_TIMEOUT_MS
          ) {
            (next ??= new Map(previous)).set(id, {
              ...feedback,
              pending: false,
              text: "暂未收到测速结果",
            });
          }
        }
        return next ?? previous;
      });
    };
    const poll = async () => {
      if (busy) return;
      busy = true;
      try {
        const next = await reader.status();
        if (stopped) return;
        setStatus(next);
        const state = await reader.snapshot();
        if (stopped) return;
        setSnapshot(state);
        syncProbeFeedback(state);
        const resourceState = await reader
          .resources(focusedSession(state))
          .catch(() => null);
        if (!stopped) {
          setResources(resourceState);
        }
      } catch (e) {
        if (!stopped) setReadError(String(e));
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = setInterval(() => {
      syncProbeFeedback();
      void poll();
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [reader]);

  useEffect(() => {
    if (!reader.isNative()) return;
    let stopped = false;
    let busy = false;
    let cursor: number | undefined;
    generation.current++;
    const filters = JSON.parse(queryKey) as Record<string, unknown>;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const checkpoint = await reader.status();
        if (stopped) return;
        const rows = await reader.query({ ...filters, after: cursor });
        if (stopped) return;
        const first = cursor === undefined;
        if (first) setHasOlder(true);
        if (first) {
          setRecords(rows);
        } else if (rows.length) {
          const following = followTail.current;
          setRecords((old) => {
            const added = rows.filter((row) => row.id > (old.at(-1)?.id ?? 0));
            const limit = following ? Math.max(2000, old.length) : 5000;
            return added.length ? [...old, ...added].slice(-limit) : old;
          });
        }
        cursor = Math.max(checkpoint.latestId, rows.at(-1)?.id ?? 0);
        setReadError("");
      } catch (e) {
        if (!stopped) setReadError(String(e));
      } finally {
        busy = false;
      }
    };
    const initial = setTimeout(() => {
      void refresh();
    }, 200);
    const timer = setInterval(() => {
      void refresh();
    }, 1000);
    return () => {
      stopped = true;
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [queryKey, reader]);

  async function older() {
    const expected = generation.current;
    const oldest = records[0];
    if (!oldest) return;
    followTail.current = false;
    setLoadingOlder(true);
    setOlderError("");
    try {
      const rows = await reader.query({ ...query, before: oldest.id });
      if (expected !== generation.current) return;
      setRecords((old) => {
        const remaining = 5000 - old.length;
        return remaining > 0 && rows.length
          ? [...rows.slice(-remaining), ...old]
          : old;
      });
      setHasOlder(rows.length === 500);
    } catch (e) {
      if (expected === generation.current) setOlderError(String(e));
    } finally {
      setLoadingOlder(false);
    }
  }
  async function exportLogs() {
    setExporting(true);
    setExportFeedback(undefined);
    try {
      const count = await reader.export(query);
      setExportFeedback({
        text: count === null ? "已取消导出" : `已导出 ${count} 条匹配日志`,
      });
    } catch (e) {
      setExportFeedback({ text: `导出失败：${String(e)}`, error: true });
    } finally {
      setExporting(false);
    }
  }
  async function probeConnection(id: string) {
    const startedAt = Date.now();
    setProbeFeedback((previous) =>
      new Map(previous).set(id, {
        startedAt,
        pending: true,
        text: "正在提交测速…",
      }),
    );
    function update(pending: boolean, text: string) {
      setProbeFeedback((previous) => {
        const current = previous.get(id);
        if (current?.startedAt !== startedAt || !current.pending)
          return previous;
        return new Map(previous).set(id, { startedAt, pending, text });
      });
    }
    try {
      await reader.probeConnection(id);
      update(true, "等待测速结果…");
    } catch (e) {
      update(false, `无法提交测速：${String(e)}`);
    }
  }
  async function toggleDebugLogging(next: boolean) {
    if (!reader.isNative() || !reader.setDebugLogging || togglingDebug) return;
    setTogglingDebug(true);
    try {
      const enabled = await reader.setDebugLogging(next);
      setStatus((current) =>
        current ? { ...current, debugLogging: enabled } : current,
      );
      setReadError("");
    } catch (e) {
      setReadError(`无法切换 Debug 日志开关：${String(e)}`);
    } finally {
      setTogglingDebug(false);
    }
  }
  const globalError = !reader.isNative()
    ? "诊断历史需要 Desktop 原生服务，请在桌面客户端打开。"
    : readError;
  return (
    <main
      data-glass-root
      className={`flex h-screen flex-col gap-3 bg-base p-5 text-ink ${pressFeedback}`}
    >
      <PageHeader
        title="AAW Desktop 诊断"
        leading={<BrandMark className="ui-icon-36" />}
        description={
          tab === "storage"
            ? "本地数据占用、保存状态与分类清理"
            : "默认采集 info 及以上 · 关闭此窗口不影响采集 · ACP 原文包含消息、工具参数及图片数据"
        }
        actions={
          tab === "logs" && (
            <>
              {exportFeedback && (
                <span
                  role={exportFeedback.error ? "alert" : "status"}
                  className={`text-xs ${exportFeedback.error ? "text-danger-ink" : "text-ink-soft"}`}
                >
                  {exportFeedback.text}
                </span>
              )}
              {reader.setDebugLogging && (
                <Checkbox
                  label="采集 Debug 日志"
                  checked={Boolean(status?.debugLogging)}
                  disabled={!reader.isNative() || togglingDebug}
                  onChange={(next) => {
                    void toggleDebugLogging(next);
                  }}
                />
              )}
              <ActionButton
                tone="secondary"
                type="submit"
                className="px-3 py-1.5 text-ui-sm"
                disabled={exporting || !reader.isNative()}
                aria-busy={exporting}
                onClick={() => {
                  void exportLogs();
                }}
              >
                {exporting ? "正在导出…" : "导出匹配日志"}
              </ActionButton>
            </>
          )
        }
      />
      {(isStale || stalled.length > 0 || dropped > 0 || unconfirmed > 0) && (
        <div
          role="status"
          className="space-y-1 rounded-control border border-warn-line px-3 py-2 text-ui-sm text-warn-ink"
        >
          {isStale ? (
            <p>暂未收到主窗口的采集状态。</p>
          ) : (
            stalled.map(({ name, paused }) => (
              <p key={name}>
                {name}
                {paused
                  ? "上报已暂停，正在等待原生回执。"
                  : "上报延迟，正在尝试恢复。"}
              </p>
            ))
          )}
          {dropped > 0 && <p>本次运行的采集队列已丢弃 {dropped} 条记录。</p>}
          {unconfirmed > 0 && <p>{unconfirmed} 条记录的接收状态未确认。</p>}
        </div>
      )}
      {status?.error && (
        <p role="alert" className="text-sm text-danger-ink">
          原生日志写入失败：{status.error}
        </p>
      )}
      <nav aria-label="诊断视图">
        <SegmentedControl
          groupLabel="诊断分段"
          value={tab}
          onChange={(next) => {
            setHover(null);
            setTab(next);
          }}
          options={[
            { value: "logs", label: "日志" },
            { value: "resources", label: "资源与连接" },
            { value: "storage", label: "存储" },
          ]}
        />
      </nav>
      {globalError ? (
        <p role="alert" className="text-sm text-danger-ink">
          {globalError}
        </p>
      ) : null}
      {status?.droppedBatches ? (
        <p className="text-sm text-warn-ink">
          写入队列曾拥塞，累计 {status.droppedBatches}{" "}
          次写入请求被拒。部分请求可能已重试成功。
        </p>
      ) : null}
      {tab === "storage" ? (
        <StorageView request={reader.storage} />
      ) : tab === "logs" ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Listbox
              label="日志级别"
              value={level}
              options={[
                { value: "", label: "全部级别" },
                ...["debug", "info", "warn", "error"].map((value) => ({
                  value,
                  label: value,
                })),
              ]}
              onChange={(value) => {
                setLevel(value);
                followTail.current = true;
              }}
              className="py-1.5 text-ui-base"
            />
            <input
              aria-label="模块"
              placeholder="模块，如 host、acp"
              className={inputClass}
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                followTail.current = true;
              }}
            />
            <SessionFilter
              sessions={sessions}
              selected={selected}
              current={
                snapshot?.data.runtime.find((item) => item.isActive)?.sessionId
              }
              select={selectSession}
            />
            <input
              aria-label="关键词"
              placeholder="搜索消息、详情或关联 ID"
              className={inputClass}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                followTail.current = true;
              }}
            />
            <input
              aria-label="起始时间"
              type="datetime-local"
              className={inputClass}
              value={since}
              onChange={(e) => {
                setSince(e.target.value);
                followTail.current = true;
              }}
            />
            <Checkbox
              label="显示 ACP 原文"
              checked={includeAcpRaw}
              onChange={(next) => {
                setShowAcpRaw(next);
                if (!next && channel.toLowerCase().includes("acp-raw")) {
                  setChannel("");
                }
                followTail.current = true;
              }}
            />
            <ActionButton
              tone="secondary"
              className="px-3 py-1.5 text-ui-sm"
              onClick={() => {
                setLevel("");
                setChannel("");
                setShowAcpRaw(false);
                setText("");
                setSince("");
                selectSession(undefined);
              }}
            >
              重置
            </ActionButton>
            <span className="text-xs text-ink-mute">
              当前显示 {records.length} 条
            </span>
          </div>
          {selected && (
            <div className="break-all text-xs text-ink-mute">
              {[
                sessions.get(selected)?.project,
                selected,
                sessions.get(selected)?.connections.size
                  ? "含关联连接的公共日志"
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
          )}
          <div
            ref={list}
            className="min-h-0 flex-1 overflow-auto rounded-popover border border-line bg-surface"
            aria-label="日志列表"
            onScroll={(event) => {
              const { scrollHeight, scrollTop, clientHeight } =
                event.currentTarget;
              followTail.current = scrollHeight - scrollTop - clientHeight <= 2;
              if (!detailsPanel.current?.contains(document.activeElement))
                setHover(null);
            }}
          >
            <ActionButton
              tone="secondary"
              type="submit"
              className="px-3 py-1.5 text-ui-sm m-2"
              aria-busy={loadingOlder}
              disabled={
                !records.length ||
                loadingOlder ||
                !hasOlder ||
                records.length >= 5000
              }
              onClick={() => {
                void older();
              }}
            >
              {loadingOlder
                ? "正在加载…"
                : !hasOlder
                  ? "没有更早的记录"
                  : records.length >= 5000
                    ? "已达到显示上限"
                    : "加载更早记录"}
            </ActionButton>
            {olderError && (
              <span role="alert" className="text-xs text-danger-ink">
                加载失败：{olderError}
              </span>
            )}
            <table className="w-full table-fixed text-left text-xs">
              <thead className="sticky top-0 bg-surface">
                <tr>
                  <th className="w-40 p-2">时间</th>
                  <th className="w-16">级别</th>
                  <th className="w-32">模块 / 来源</th>
                  <th className="w-44">会话</th>
                  <th className="w-1/4">消息</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {records.map((row) => {
                  const id =
                    (typeof row.context.sessionId === "string" &&
                      row.context.sessionId) ||
                    null;
                  const session = id ? sessions.get(id) : undefined;
                  const unknown = !id && row.context.kind === "response";
                  const connection =
                    typeof row.context.connectionId === "string"
                      ? row.context.connectionId
                      : "";
                  return (
                    <tr
                      key={row.id}
                      className="border-t border-line hover:bg-hover"
                    >
                      <td className="p-2 align-top">
                        {new Date(row.at).toLocaleString()}
                      </td>
                      <td
                        className={
                          row.level === "error"
                            ? "text-danger-ink"
                            : "text-ink-soft"
                        }
                      >
                        {row.level}
                      </td>
                      <td
                        className="truncate whitespace-nowrap"
                        data-hint={`${row.channel} / ${row.source}`}
                      >
                        {row.channel}
                        {" / "}
                        <span className="text-ink-mute">{row.source}</span>
                      </td>
                      <td
                        className="truncate"
                        data-hint={[
                          session?.title,
                          id,
                          session?.project,
                          connection,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        {unknown ? (
                          "未关联"
                        ) : (
                          <TextLink
                            type="button"
                            className="inline-flex max-w-full items-center gap-2"
                            onClick={() => selectSession(id)}
                          >
                            <SessionDot id={id} />
                            <span className="truncate">
                              {id
                                ? session?.title || id
                                : connection
                                  ? "公共 · " + connection.slice(0, 8)
                                  : "公共日志"}
                            </span>
                          </TextLink>
                        )}
                      </td>
                      <td
                        className="truncate whitespace-nowrap p-2"
                        data-hint={row.message}
                      >
                        {row.message}
                        {typeof row.context.durationMs === "number"
                          ? ` · ${row.context.durationMs}ms`
                          : ""}
                        {row.hasRaw ? (
                          <TextLink
                            type="submit"
                            className="ml-2"
                            onClick={() => {
                              void showRaw(row.id);
                            }}
                          >
                            查看原文
                          </TextLink>
                        ) : null}
                      </td>
                      <td className="p-2">
                        <TextLink
                          aria-label={`详情：${row.message}`}
                          aria-haspopup="dialog"
                          aria-expanded={hover?.row.id === row.id}
                          className="block! w-full truncate whitespace-nowrap font-mono text-ink-soft!"
                          onMouseEnter={(event) =>
                            showDetails(row, event.currentTarget)
                          }
                          onMouseLeave={hideDetails}
                          onFocus={(event) =>
                            showDetails(row, event.currentTarget)
                          }
                          onClick={(event) =>
                            showDetails(row, event.currentTarget, true)
                          }
                          onBlur={hideDetails}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") setHover(null);
                          }}
                        >
                          {JSON.stringify(row.context)}
                        </TextLink>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!records.length ? (
              <p className="p-6 text-sm text-ink-mute">
                暂无匹配日志。可在主窗口执行操作，或调整筛选条件。
              </p>
            ) : null}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <p className="mb-3 text-xs text-ink-mute">
            每 2 秒自动更新
            {snapshot
              ? " · " + new Date(snapshot.at).toLocaleTimeString() + " 更新"
              : " · 等待主窗口快照"}
          </p>
          {snapshot && status && status.now - snapshot.at > 10000 ? (
            <p className="text-warn-ink">
              主窗口状态更新延迟，以下为最近一次快照。
            </p>
          ) : null}
          <>
            <ResourceReport
              resources={resources}
              focusedSession={focusedSession(snapshot)}
              connections={snapshot?.data.connections ?? []}
              now={status?.now}
              jsHeapBytes={
                snapshot?.data.memorySamplingSupported
                  ? snapshot.data.memory?.at(-1)?.bytes
                  : undefined
              }
            >
              {snapshot?.data.agentRuntimes?.map((entry) => (
                <section
                  key={entry.provider}
                  className="rounded-popover border border-line bg-surface px-4 py-3 text-ui-sm"
                >
                  <h2 className="font-semibold">
                    {entry.provider.toUpperCase()} 运行状态
                  </h2>
                  <p className="mt-1 text-ink-mute">
                    会话通道 {entry.sessions} · 运行中 {entry.running} · 订阅{" "}
                    {entry.subscriptions} · 已派发 {entry.dispatched} ·
                    未识别事件 {entry.unknownEvents}
                  </p>
                  {entry.lastDispatchMs !== undefined && (
                    <p>
                      最近一次调用同步耗时 {entry.lastDispatchMs.toFixed(2)} ms
                    </p>
                  )}
                  {entry.lastError && (
                    <p>
                      最近一次失败 ·{" "}
                      {
                        {
                          not_sent: "未发送",
                          unknown: "结果待核实",
                          unsupported: "不支持",
                          rejected: "已拒绝",
                        }[entry.lastError]
                      }
                    </p>
                  )}
                </section>
              ))}
              <ConnectionReport
                runtime={snapshot?.data.runtime ?? []}
                connections={snapshot?.data.connections ?? []}
                probeFeedback={probeFeedback}
                probe={(id) => {
                  void probeConnection(id);
                }}
              />
            </ResourceReport>
          </>
        </div>
      )}
      {raw && (
        <ModalShell
          size="preview"
          label="ACP 原始报文"
          dismissOnBackdrop={false}
          onDismiss={() => setRaw(null)}
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-4">
            <h2 className="mr-auto text-ui-base font-medium">
              ACP 原始报文 · {raw.id}
            </h2>
            {raw.loading || raw.error ? (
              <ActionButton tone="secondary" size="compact" disabled>
                复制原文
              </ActionButton>
            ) : (
              <CopyButton
                key={raw.id}
                label="复制原文"
                getText={() => raw.text}
              />
            )}
            <ActionButton
              tone="secondary"
              size="compact"
              autoFocus
              onClick={() => setRaw(null)}
            >
              关闭原文
            </ActionButton>
          </div>
          {raw.error ? (
            <p role="alert" className="p-4 text-ui-sm text-danger-ink">
              {raw.error}
            </p>
          ) : raw.loading ? (
            <p role="status" className="p-4 text-ui-sm text-ink-soft">
              正在读取原文…
            </p>
          ) : (
            <pre
              tabIndex={0}
              aria-label="原文内容"
              className="min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-all p-4 text-ui-sm focus-visible:keyboard-focus-marker"
            >
              {raw.text}
            </pre>
          )}
        </ModalShell>
      )}
      {createPortal(
        <HintSurface
          ref={detailsPanel}
          open={hover !== null}
          role="dialog"
          aria-label="原始日志详情"
          className={`fixed z-50 flex max-h-[min(360px,calc(100vh-32px))] flex-col p-3 ${pressFeedback}`}
          style={
            hover
              ? { left: hover.left, top: hover.top, width: hover.width }
              : undefined
          }
          onMouseEnter={keepDetails}
          onMouseLeave={hideDetails}
          onFocus={keepDetails}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              hideDetails();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeDetails();
            }
          }}
        >
          {hover && (
            <>
              <div className="mb-2 flex flex-wrap items-center gap-2 text-ui-sm">
                <span className="min-w-0 flex-1 truncate">
                  {hover.row.message} · {hover.row.source} · {hover.row.runId}
                </span>
                {typeof hover.row.context.operationId === "string" ? (
                  <ActionButton
                    tone="secondary"
                    type="submit"
                    className="px-3 py-1.5 text-ui-sm"
                    onClick={() => {
                      setText(String(hover.row.context.operationId));
                      followTail.current = true;
                      setHover(null);
                    }}
                  >
                    关联操作
                  </ActionButton>
                ) : null}
                <CopyButton
                  key={hover.row.id}
                  getText={() => JSON.stringify(hover.row.context, null, 2)}
                />
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={closeDetails}
                >
                  关闭
                </ActionButton>
              </div>
              <pre className="min-h-0 select-text overflow-auto whitespace-pre-wrap break-all text-ui-sm">
                {JSON.stringify(hover.row.context, null, 2)}
              </pre>
            </>
          )}
        </HintSurface>,
        document.body,
      )}
    </main>
  );
}
