import { ACTIVITY_NOTE, ACTIVITY_WORD, needsYou, nodeActivity, type NodeActivity } from "../status/nodeActivity.ts";
import { useSessionLookup } from "./useSessionLookup.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
/**
 * 一次运行的视图（AAW 面板第三层；外壳与导航见 WorkflowPanel.tsx）。
 *
 * 结构自上而下：
 * - **头部两行**：标题 + 总结 + 唯一可用的运行动作 + 「⋯」（再次运行、刷新）；
 *   状态词 + 阶段进度 + 当前节点 + 工作流 · 起点 · 用时，需求原文点开再看。
 * - **一条横幅**：阻塞 / 中断 / 服务错误 / 版本不匹配 / 等你回复 / 等你确认都收进
 *   同一条——首行人话原因，错误码折叠，最多一个主操作（等你确认另有「退回…」）；
 * - **画布**：FlowStages 展示阶段及其步骤，按需向右展开子流程；
 * - **检视器**：面板 ≥ 700px（或完整视图）放画布右侧，否则放画布下方。
 *   头部是状态、轮次圆点和「打开会话」；正文按节点处境给内容（NodeDetail），
 *   原始结果折叠在最后；运行停着时可切到「处置」页（DisposePanel：重跑、
 *   回退、跳过改道、采用已提交的结果，执行前先看预览；ADR 031）。
 *
 * 数据源：每 runId 快照流 `service.snapshot`，动作经 intervene / confirm /
 * reconcile / stop / recover / resume；状态词汇统一由 status/snapshot.ts 给出。
 */
import { RunSummaryPage } from "./RunSummaryPage.tsx";
import { summarizeRun } from "./runSummary.ts";
import { agentErrorMessage, describeError, joinHint, type ErrorText } from "../status/errorText.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type {
  CanvasNodeSnapshot,
  CanvasSnapshot,
  WorkflowCatalog,
  WorkflowService,
} from "../types.ts";
import {
  gateOf,
  isSettled,
  nodeStatus,
  recordStatus,
  runStop,
  STATE_LABEL,
  statusLabel,
  stopSentence,
  type NodeState,
  type RunStop,
} from "../status/snapshot.ts";
import { StatusWord } from "./StatusWord.tsx";
import { progressStages } from "./runProgress.ts";
import { FlowStages, type FlowReveal } from "./FlowStages.tsx";
import { durationPhrase, formatDuration, formatStart, useNow } from "./time.ts";
import { nodeTiming, runActiveMs, runClock, runWaitedMs } from "../status/timing.ts";
import { kindBadge } from "./nodeText.ts";
import { NodeDetail } from "./NodeDetail.tsx";
import { DisposePanel } from "./DisposePanel.tsx";
import { SplitPane, SPLIT_WIDE } from "./SplitPane.tsx";
import { MoreMenu } from "./MoreMenu.tsx";
import { disposeActions } from "./dispose.ts";
import { describeResult, entryConditions } from "./nodeDetail.ts";
import "./workflowPanel.css";
import { dangerSize, iconButton } from "./buttons.ts";
import { ActionButton, Badge, DangerButton } from "../../../shared/ui/controls.tsx";
import { XIcon } from "../../../shared/ui/icons.tsx";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { InlineConfirm } from "../../../shared/ui/InlineConfirm.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";

type ActorRecord = CanvasSnapshot["actors"][number];
type InspectorPage = "detail" | "dispose";
/** 面板够宽时检视器放右侧（原型阈值）。 */

/** 节点详情候选结果（引擎 result_candidates 的宽容形状）。 */
interface ResultCandidate {
  readonly id: string;
  readonly result: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? value as Record<string, unknown> : null;

function candidateOf(value: unknown): ResultCandidate | null {
  const record = asRecord(value);
  if (record === null) return null;
  return {
    id: typeof record.id === "string" ? record.id : "",
    result: record.result ?? null,
  };
}

export function RunView({ service, runId, onRunAgain, onOpenWorkflow, onOpenSession: openSession, onOpenFile }: {
  service: WorkflowService;
  runId: string;
  /** 「再次运行」：回到启动表单，预选这次运行的工作流与起点。 */
  /** 再次运行：新开一个会话，输入框里放好这个起点和上次的需求（ADR 039）。 */
  onRunAgain?: () => void;
  /** 到左侧「工作流」功能区看这次运行用的工作流（ADR 038）。 */
  onOpenWorkflow?: (id: string) => void;
  /** 节点会话 → 中央 SessionView（project.sessions.openSessionFromEntry）。 */
  onOpenSession?: (sessionId: string) => void;
  /** 结果里的文件路径 → 工作台打开文件。 */
  onOpenFile?: (path: string) => void;
}) {
  const [catalog, setCatalog] = useState<WorkflowCatalog | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<ErrorText | null>(null);
  const [selectedCallPath, setSelectedCallPath] = useState<string[]>([]);
  const [selectedPhase, setSelectedPhase] = useState<string | undefined>();
  const [selectedOrdinal, setSelectedOrdinal] = useState<number | undefined>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<InspectorPage | undefined>();
  const [confirmStop, setConfirmStop] = useState(false);
  // 早先的运行没记下所属 Agent：继续前请人确认用当前的。
  const [confirmAgent, setConfirmAgent] = useState(false);
  // 运行总结（ADR 035）：和画布二选一显示。
  const [showSummary, setShowSummary] = useState(false);
  const [showRequirement, setShowRequirement] = useState(false);
  const [doneDismissed, setDoneDismissed] = useState(false);
  // 节点计划由服务保存；收到计划更新时只需重新读取。
  const [, setPlanVersion] = useState(0);
  const [panelWidth, setPanelWidth] = useState(0);
  const panelRef = useRef<HTMLElement | null>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const [reveal, setReveal] = useState<FlowReveal | undefined>();
  const store = useMemo(() => (runId === "" ? undefined : service.snapshot(runId)), [service, runId]);
  const snapshot = useRegisteredSnapshot(store, (value) => value ?? null);
  const onOpenSession = snapshot?.unassigned ? undefined : openSession;
  // 节点在会话里正在干什么：和会话视图读同一份会话状态（ADR 040）。
  const session = useSessionLookup(service);

  // 服务事件泵：快照由服务刷新，这里只接错误与计划更新（Agent 的话在会话里看）。
  useEffect(() => {
    let live = true;
    const unsubscribe = service.subscribe((event) => {
      if (!live) return;
      // 服务退出由外层面板统一显示（带诊断日志末尾），这里不重复。
      if (event.type === "service-exit") return;
      if (event.type === "snapshot-error") {
        setError(typeof event.message === "string" && event.message !== "" ? describeError(event.message) : { title: "运行快照刷新失败。", hint: "可以点「刷新」重试。" });
        return;
      }
      // 运行出错不另存一份：引擎把失败记在运行上（继续运行时清掉），横幅只读那一份（ADR 040）。
      if (event.type === "acp-event") {
        const instance = event.instance as { siteId?: unknown; ordinal?: unknown } | undefined;
        const update = event.event as { type?: unknown; text?: unknown } | undefined;
        const siteId = typeof instance?.siteId === "string" ? instance.siteId : null;
        const ordinal = typeof instance?.ordinal === "number" ? instance.ordinal : null;
        if (event.runId !== runId || siteId === null || ordinal === null) return;
        if (update?.type === "plan") setPlanVersion((version) => version + 1);
      }
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [service, runId]);

  // 用时随时间走：每 30 秒刷新一次显示。运行停下后，没结束的节点用时停在停下那一刻。
  const now = useNow(30_000);
  const clock = runClock(snapshot, now);

  // 画布目录取自运行快照里捕获的定义（运行固定在启动时的定义版本上）；
  // 渲染期派生，快照暂缺目录时保留上一份。
  if (snapshot?.catalog && snapshot.catalog !== catalog) setCatalog(snapshot.catalog);

  // 检视器位置随面板宽度：够宽放右侧，否则放下方。
  useEffect(() => {
    const element = panelRef.current;
    if (!element) return;
    const measure = () => setPanelWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 运行切换：视图重置在渲染期完成（React adjust-state-during-render）。
  const [renderedRunId, setRenderedRunId] = useState("");
  if (renderedRunId !== runId) {
    setRenderedRunId(runId);
    setDoneDismissed(false);
    setConfirmAgent(false);
    clearSelection();
  }

  function clearSelection(): void {
    setSelected("");
    setSelectedOrdinal(undefined);
    setTab(undefined);
  }

  const byId = useMemo(() => new Map(catalog?.nodes.map((node) => [node.id, node]) ?? []), [catalog]);
  const runningRecord = snapshot?.active ? snapshot.nodes.find((item) => item.status === "running") : undefined;
  const mismatch = !!snapshot?.run?.args && !!catalog && snapshot.run.args.workflowRevision !== catalog.revision;
  const selectedRecords = snapshot?.nodes.filter((item) =>
    item.siteId === selected &&
    (selectedPhase === undefined || item.phaseId === selectedPhase) &&
    selectedCallPath.every((id, index) => item.callPath?.[index] === id),
  ).sort((a, b) => b.ordinal - a.ordinal) ?? [];
  const node = byId.get(selected);
  const record = selectedRecords.find((item) => item.ordinal === selectedOrdinal) ?? selectedRecords[0];
  const latestRecord = selectedRecords[0];
  const state = nodeStatus(node ?? { id: "" }, snapshot ? { ...snapshot, nodes: record ? [record] : [] } : null, session);
  const candidates = (latestRecord?.status === "running" || latestRecord?.status === "failed") && !snapshot?.active
    ? (latestRecord.candidates ?? []).map((value) => candidateOf(value)).filter((item): item is ResultCandidate => item !== null)
    : [];
  // 停摆后第一个结果未知的动作：横幅的「去处理」直达它的处置页。
  const stuckRecord = snapshot && !snapshot.active ? snapshot.nodes.find((item) => (item.status === "running" || item.status === "failed") && item.mark === undefined) : undefined;
  const uncertain = snapshot?.nodes.filter((item) => (item.status === "running" || item.status === "failed") && item.mark === undefined && (item.kind === "ask" || item.kind === "world-run")) ?? [];
  const withoutAuthorization = uncertain.filter((item) => !snapshot?.retries?.some((retry) => retry.siteId === item.siteId && retry.ordinal === item.ordinal));
  // 检视器头部直达：当前所看轮次的节点会话（Agent 节点）。
  const recordSession = node?.kind === "agent" && record ? sessionOf(record, snapshot?.actors ?? []) : undefined;
  // 本轮的开始时间与用时；等你回复的时间单独说明。作废的记录不显示用时。
  const timing = record && record.mark !== "superseded" ? nodeTiming(record, clock) : null;
  const recordTime = timing
    ? `${formatStart(timing.startedAt, now)}开始 · ${durationPhrase(timing.finished || !clock.active ? "用时" : "已运行", timing.elapsedMs)}${timing.waitedMs >= 60_000 ? `（其中等你 ${formatDuration(timing.waitedMs)}）` : ""}`
    : "";
  // 处置只在运行停着、没有别的进程占用时可做。
  const disposable = !!record && !snapshot?.unassigned && !snapshot?.hasLease && disposeActions(snapshot, record, candidates.length).length > 0;
  const page: InspectorPage = tab === "dispose" && record ? "dispose" : "detail";
  const described = describeResult(record?.result, node?.labels, snapshot?.artifacts);
  // 发现已由流程接手（或运行已落定）：结论照写，但不再用警示色。
  const resultView = described?.conclusion && state.state === "done-findings"
    ? { ...described, conclusion: { ...described.conclusion, tone: "neutral" as const } }
    : described;
  const conditions = node && !record && catalog?.structure
    ? entryConditions(catalog.structure, node.id, selectedPhase, (site) => byId.get(site)?.label ?? site)
    : [];
  const wide = panelWidth >= SPLIT_WIDE;


  async function run(cause: () => Promise<unknown>): Promise<void> {
    setError(null);
    try {
      await cause();
    } catch (caught) {
      setError(describeError(caught));
    }
  }

  async function reload(): Promise<void> {
    setError(null);
    try {
      await service.refresh();
    } catch (cause) {
      setError(describeError(cause));
    }
  }

  async function commit(cause: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await cause();
      return true;
    } catch (caught) {
      setError(describeError(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function resume(useCurrentAgent = false): Promise<void> {
    setConfirmAgent(false);
    await commit(async () => {
      try {
        await service.resume(runId, useCurrentAgent ? { useCurrentAgent } : undefined);
      } catch (cause) {
        if (describeError(cause).code !== "RUN_AGENT_UNCONFIRMED") throw cause;
        setConfirmAgent(true);
      }
    });
  }

  function select(site: string, path: string[], phase?: string): void {
    if (site !== selected || phase !== selectedPhase) {
      setTab(undefined);
      setSelectedOrdinal(undefined);
    }
    setSelected(site);
    setSelectedCallPath(path);
    setSelectedPhase(phase);
  }

  /** 打开某条记录的详情（确认关卡的「查看」）：画布定位到它。 */
  function showRecord(target: CanvasNodeSnapshot): void {
    select(target.siteId, [...target.callPath], target.phaseId ?? undefined);
    setSelectedOrdinal(target.ordinal);
    setTab("detail");
    setShowSummary(false);
    flashNode(target);
  }

  /** 打开某条记录的处置页（横幅的「去处理」「退回…」）。 */
  function openDispose(target: CanvasNodeSnapshot): void {
    select(target.siteId, [...target.callPath], target.phaseId ?? undefined);
    setSelectedOrdinal(target.ordinal);
    setTab("dispose");
    flashNode(target);
  }

  /** 跳转定位：流程图展开到这个节点，卡片外圈闪一下（只在跳转时，普通点击不闪）。 */
  function flashNode(target: CanvasNodeSnapshot): void {
    setReveal({ site: target.siteId, phaseId: target.phaseId ?? undefined, token: Date.now() });
  }

  // ------------------------------------------------------------ 派生呈现
  // 流程停下是流程层的事实（引擎记录）：横幅写停在哪、为什么、怎么处理；步骤卡片只显示自己的状态。
  const stop = snapshot?.run ? runStop(snapshot.run, catalog) : null;
  const interrupted = snapshot?.run?.status === "running" && !snapshot.active;
  const runState: NodeState = !snapshot?.run ? "pending"
    : snapshot.active ? "running"
      : interrupted || withoutAuthorization.length > 0 ? "stuck"
        : snapshot.run.status === "blocked" || snapshot.run.status === "waiting" ? "blocked"
          : snapshot.run.status === "completed" ? "done"
            : snapshot.run.status === "failed" ? "failed" : "pending";
  const stopping = snapshot?.active === true && snapshot.run?.stopping === true;
  const stages = progressStages(catalog, snapshot);
  // 要你去会话里做点什么的节点（等回复、你打断了、出错、等你处理）：说法与会话一致（ADR 040）。
  const attentionRecords = snapshot?.active && !stopping
    ? snapshot.nodes.flatMap((item) => {
      const activity = nodeActivity(item, true, session?.(sessionOf(item, snapshot.actors)));
      return needsYou(activity) ? [{ item, activity: activity! }] : [];
    })
    : [];
  const awaitingRecords = attentionRecords.map(({ item }) => item);
  const awaitingRecord = awaitingRecords[0];
  const awaiting = awaitingRecord && {
    label: byId.get(awaitingRecord.siteId)?.label ?? awaitingRecord.siteId,
    sessionId: sessionOf(awaitingRecord, snapshot?.actors ?? []),
    more: awaitingRecords.length - 1,
    activities: attentionRecords.map(({ activity }) => activity),
  };
  const runWord = !snapshot?.run ? ""
    : stopping ? "正在停止"
    : interrupted ? "已中断"
    : awaiting ? ACTIVITY_WORD[awaiting.activities[0]!]
    : statusLabel(snapshot.run, catalog);
  const waitingItems = awaitingRecords.map((item) => {
    const label = byId.get(item.siteId)?.label ?? item.siteId;
    const peers = awaitingRecords.filter((other) => (byId.get(other.siteId)?.label ?? other.siteId) === label);
    const position = peers.indexOf(item) + 1;
    return {
      record: item,
      label: peers.length > 1 ? `${label}（第 ${position} 个实例）` : label,
      sessionId: sessionOf(item, snapshot?.actors ?? []),
    };
  });
  const openWaiting = (item: (typeof waitingItems)[number]) => {
    if (!item.sessionId || !onOpenSession) return;
    select(item.record.siteId, [...item.record.callPath], item.record.phaseId ?? undefined);
    setSelectedOrdinal(item.record.ordinal);
    onOpenSession(item.sessionId);
  };
  const currentLabel = (() => {
    const focus = awaitingRecord ?? runningRecord ?? stuckRecord;
    return focus ? byId.get(focus.siteId)?.label ?? focus.siteId : "";
  })();
  // 等你确认：关卡所在步骤里最近完成的那条记录（退回时从它的步骤重做）。
  const gates = snapshot && !snapshot.active ? snapshot.gates ?? [] : [];
  const gate = gates[0];
  const gateRecord = gate ? snapshot?.nodes.filter((item) => item.mark === undefined && gateOf(item, [gate])).sort((a, b) => b.ordinal - a.ordinal)[0] : undefined;
  const gating = gate && {
    step: gateRecord ? byId.get(gateRecord.siteId)?.label ?? gateRecord.siteId : gate.phase,
    route: gate.label,
    more: gates.length - 1,
  };
  const banner = bannerOf({ error, snapshot, stop, mismatch, stuckRecord, awaiting, gating });
  const summary = snapshot?.run ?? service.runs().find((item) => item.runId === runId) ?? null;
  const runName = summary?.name || catalog?.name || "工作流";
  const runTitle = summary?.title || runName;
  const settled = !snapshot?.active && summary !== null && summary.status !== "running";
  // 只算真正在跑的时间：停着的那段不计（ADR 035 用时）。
  const activeMs = snapshot ? runActiveMs(snapshot.nodes, now, snapshot.active, clock) : 0;
  const elapsed = activeMs > 0 ? formatDuration(activeMs) : "";
  // 其中等你回复的时间；不足 1 分钟不提。
  const waitedTotal = snapshot ? runWaitedMs(snapshot.nodes, clock) : 0;
  const summaryView = showSummary && snapshot ? summarizeRun(snapshot, now) : null;
  const completed = snapshot?.run?.status === "completed" && !snapshot.active;
  const handoffLine = completed && snapshot ? summarizeRun(snapshot, now)?.handoff?.text.split("\n")[0] ?? "" : "";
  const waitedText = waitedTotal >= 60_000 ? `（其中等你 ${formatDuration(waitedTotal)}）` : "";

  return <section className="workflow-run" aria-label="流程运行" ref={panelRef}>
    <header className="workflow-head">
      <div className="workflow-head-row workflow-run-titlebar">
        <b className="workflow-run-name" data-hint={runTitle}>{runTitle}</b>
        <span className="workflow-run-action">
          {snapshot?.run && <ActionButton type="button" tone="secondary" size="compact" onClick={() => setShowSummary(!showSummary)} aria-pressed={showSummary} data-hint="这次运行的概况、各节点做了什么和产出文件">{showSummary ? "返回流程图" : "总结"}</ActionButton>}
          {snapshot?.active && <DangerButton className={dangerSize} onClick={() => setConfirmStop(true)} disabled={confirmStop || stopping}>停止</DangerButton>}
          {snapshot?.unassigned && <span className="text-ink-mute">待关联项目</span>}
          {snapshot?.run && !snapshot.unassigned && !snapshot.active && snapshot.hasLease && <ActionButton type="button" tone="primary" size="compact" onClick={() => void run(() => service.recover(runId, "Desktop：确认服务进程退出后解除占用"))}>检查并解除占用</ActionButton>}
          {snapshot?.run && !snapshot.unassigned && !snapshot.active && !snapshot.hasLease && snapshot.run.status === "stopped" && withoutAuthorization.length === 0 && <ActionButton type="button" tone="primary" size="compact" disabled={busy || confirmAgent} onClick={() => void resume()}>继续运行</ActionButton>}
          <MoreMenu entries={[
            ...(onRunAgain && summary?.workflowId && !snapshot?.unassigned ? [{ id: "again", label: "再次运行", onSelect: onRunAgain }] : []),
            ...(onOpenWorkflow && summary?.workflowId ? [{ id: "workflow", label: "查看工作流", onSelect: () => onOpenWorkflow(summary.workflowId) }] : []),
            { id: "refresh", label: "刷新", onSelect: () => void reload() },
          ]} />
        </span>
      </div>
      {snapshot?.active && confirmStop && <InlineConfirm className="workflow-stop-confirm" label="确认停止" message="正在执行的节点会被中断，之后可以继续运行或处置。确定停止？" confirmLabel="停止" getReturnFocus={() => stopButton.current} onConfirm={() => { setConfirmStop(false); void run(() => service.stop(runId)); }} onCancel={() => setConfirmStop(false)} />}
      {!snapshot?.active && confirmAgent && <InlineConfirm tone="neutral" label="确认 Agent" message="这次运行没有记下用的是哪个 Agent。用当前选中的 Agent 继续？如果当时用的是另一个，请先切换过去。" confirmLabel="继续运行" onConfirm={() => void resume(true)} onCancel={() => setConfirmAgent(false)} />}
      <div className="workflow-head-row workflow-run-meta">
        {snapshot?.run && <StatusWord state={runState} waiting={awaiting !== undefined} label={runWord} />}
        {stages.length > 0 && <span className="workflow-progress" aria-label={`阶段进度 ${stages.filter((s) => isSettled(s.state)).length}/${stages.length}`}>
          {stages.map((stage) => <i key={stage.id} className={`state-${stage.state}`} data-hint={`${stage.label} · ${STATE_LABEL[stage.state]}`} />)}
          <small>{stages.filter((s) => isSettled(s.state)).length}/{stages.length}</small>
        </span>}
        {/* 等回复由下面的横幅说，这里只写停在哪一步。 */}
        {currentLabel && (awaiting && banner?.action === "open-session"
          ? <span className="workflow-current">当前 · <b>{currentLabel}</b></span>
          : awaiting
          ? <span className="workflow-current attention">{ACTIVITY_WORD[awaiting.activities[0]!]} · <b>{currentLabel}</b></span>
          : <span className="workflow-current">{snapshot?.active ? "当前" : "停在"} · <b>{currentLabel}</b></span>)}
        {summary && <span className="workflow-run-info" data-hint={summary.createdAt != null ? `${formatStart(summary.createdAt, now)}开始` : undefined}>
          {runName}{summary.entryLabel ? ` · ${summary.entryLabel}` : ""}{elapsed ? ` · ${settled ? "用时" : "已运行"} ${elapsed}${waitedText}` : ""}
        </span>}
        {summary?.requirement && <TextLink className="shrink-0" aria-expanded={showRequirement} onClick={() => setShowRequirement(!showRequirement)}>需求</TextLink>}
      </div>
      {showRequirement && summary?.requirement && <p className="workflow-run-requirement">{summary.requirement}</p>}
    </header>

    {error && snapshot?.run?.failure?.code && error.code !== snapshot.run.failure.code && <Callout tone="danger" className="workflow-callout" title={joinHint(error)} onDismiss={() => setError(null)} />}
    {banner && <Callout
      tone={banner.tone}
      className="workflow-callout"
      title={banner.title}
      details={banner.code || banner.detail ? [banner.code, banner.detail].filter(Boolean).join("\n") : undefined}
      onDismiss={banner.action === "dismiss" ? () => setError(null) : undefined}
      actions={banner.action === "dispose" && stuckRecord && !(page === "dispose" && record === stuckRecord)
        ? <ActionButton type="button" tone="primary" size="compact" onClick={() => openDispose(stuckRecord)}>去处理</ActionButton>
        : banner.action === "open-session" && waitingItems.length === 1 && waitingItems[0]!.sessionId && onOpenSession
          ? <ActionButton type="button" tone="secondary" size="compact" onClick={() => openWaiting(waitingItems[0]!)}>打开会话</ActionButton>
        : banner.action === "confirm" && gate ? <>
          {gateRecord && <ActionButton type="button" tone="secondary" size="compact" onClick={() => showRecord(gateRecord)}>查看</ActionButton>}
          {gateRecord && <ActionButton type="button" tone="secondary" size="compact" onClick={() => openDispose(gateRecord)}>退回…</ActionButton>}
          <ActionButton type="button" tone="primary" size="compact" disabled={busy} onClick={() => void commit(() => service.confirm(runId, gate.instance))}>继续</ActionButton>
        </> : undefined}
    >
      {banner.hint}
      {banner.action === "open-session" && waitingItems.length > 1 && <div className="workflow-waiting-list" aria-label="等待回复的节点">
        {waitingItems.map((item) => <div className="workflow-waiting-item" key={`${item.record.siteId}@${item.record.ordinal}`}>
          <strong>{item.label}</strong>
          {item.sessionId && onOpenSession && <ActionButton type="button" tone="secondary" size="compact" onClick={() => openWaiting(item)}>打开会话</ActionButton>}
        </div>)}
      </div>}
    </Callout>}

    {!banner && completed && !showSummary && !doneDismissed && <Callout
      tone="ok"
      role="status"
      className="workflow-callout"
      title="已完成"
      onDismiss={() => setDoneDismissed(true)}
      actions={<ActionButton type="button" tone="secondary" size="compact" onClick={() => setShowSummary(true)}>查看总结</ActionButton>}
    >{handoffLine.length > 90 ? `${handoffLine.slice(0, 90)}…` : handoffLine || undefined}</Callout>}
    {showSummary && summaryView ? <div className="workflow-workspace workflow-summary-wrap">
      <RunSummaryPage
        summary={summaryView}
        now={now}
        onOpenFile={onOpenFile}
        onSelectStep={(step) => {
          setShowSummary(false);
          select(step.siteId, [...step.callPath], step.phaseId ?? undefined);
          setSelectedOrdinal(step.ordinal);
        }}
      />
    </div> : <SplitPane wide={wide} aside={node && <aside className="workflow-inspector" aria-label="节点详情">
      <div className="workflow-inspector-head">
        <b data-hint={node.label}>{node.label}</b>
        {node.kind !== "agent" && <Badge>{kindBadge(node.kind)}</Badge>}
        <StatusWord
          state={state.state}
          waiting={needsYou(state.activity ?? null)}
          label={needsYou(state.activity ?? null) && state.activity ? ACTIVITY_WORD[state.activity] : undefined}
        />
        {<IconButton iconSize="compact" type="button" className={iconButton} onClick={() => { setSelected(""); clearSelection(); }} aria-label="关闭节点详情"><XIcon className="ui-icon-14" /></IconButton>}
      </div>
      {(selectedRecords.length > 1 || (recordSession && onOpenSession)) && <div className="workflow-inspector-actions">
        {recordSession && onOpenSession && <ActionButton type="button" tone="secondary" size="compact" aria-label="打开本轮会话" onClick={() => onOpenSession(recordSession)}>打开会话</ActionButton>}
        {selectedRecords.length > 1 && <span className="workflow-rounds" role="group" aria-label="执行轮次">
          {[...selectedRecords].reverse().map((item) => {
            const selected = item.ordinal === record?.ordinal;
            return (
              <ActionButton contentLayout="custom"
                key={item.ordinal}
                tone="ghost"
                aria-pressed={selected}
                aria-label={`第 ${item.ordinal} 轮`}
                data-hint={`第 ${item.ordinal} 轮 · ${recordStatus(item)}`}
                className="grid min-h-7 min-w-7 shrink-0 place-items-center p-1"
                onClick={() => setSelectedOrdinal(item.ordinal)}
              >
                <span aria-hidden="true" className={`ui-icon-8 rounded-pill ${selected ? "bg-ink" : "bg-ink-mute"}`} />
              </ActionButton>
            );
          })}
        </span>}
      </div>}
      {(state.note || record) && <p className="workflow-inspector-note">
        {record && <span>第 {record.ordinal} 轮{selectedRecords.length > 1 ? ` / 共 ${selectedRecords.length} 轮` : ""}</span>}
        {recordTime && <span>{recordTime}</span>}
        {state.note && <span className={state.noteAttention ? "attention" : undefined}>{state.note}</span>}
      </p>}
      <div className="workflow-inspector-body">
        {page === "dispose" && record
          ? <DisposePanel
            key={`${record.siteId}#${record.ordinal}`}
            service={service}
            runId={runId}
            snapshot={snapshot}
            catalog={catalog}
            record={record}
            candidates={record.ordinal === latestRecord?.ordinal ? candidates : []}
            onDone={(message) => { setTab("detail"); setSelectedOrdinal(undefined); if (message) setError(describeError(message)); }}
            onCancel={() => setTab("detail")}
          />
          : <NodeDetail
            steps={node.steps}
            conditions={conditions}
            executed={record !== undefined}
            running={record?.status === "running" && !!snapshot?.active}
            plan={record ? service.nodePlan(runId, record.siteId, record.ordinal) : null}
            view={resultView}
            raw={record?.result}
            sessionMissing={node.kind === "agent" && record !== undefined && recordSession === undefined}
            onOpenFile={onOpenFile}
          >
            {record?.ordinal === latestRecord?.ordinal && candidates.map((candidate, index) => <Disclosure key={candidate.id || index} className="workflow-candidate" summary={`Agent 已提交的结果 ${index + 1} · 流程尚未接受`}><pre>{typeof candidate.result === "string" ? candidate.result : JSON.stringify(candidate.result, null, 2)}</pre></Disclosure>)}
            {record?.mark === "superseded" && <p className="workflow-inspector-note">这一轮已被回退作废，只供回看。</p>}
            {disposable && (snapshot?.active
              ? <ActionButton type="button" tone="secondary" size="compact" disabled data-hint="运行正在执行；先在上方停止运行">处置…</ActionButton>
              : <ActionButton type="button" tone="secondary" size="compact" onClick={() => setTab("dispose")}>处置…</ActionButton>)}
          </NodeDetail>}
      </div>
</aside>}>
    {mismatch ? <div className="workflow-empty">这次运行使用了其他流程版本，当前画布不能可靠映射其节点。</div>
      : catalog?.structure && catalog.entry ? <FlowStages
        key={runId || catalog.id}
        label="流程画布"
        rootLabel={runName}
        entry={catalog.entry}
        structure={catalog.structure}
        nodes={catalog.nodes}
        stages={catalog.stages}
        snapshot={snapshot}
        selected={selected}
        selectedPhase={selectedPhase}
        reveal={reveal}
        now={now}
        planOf={(item) => service.nodePlan(runId, item.siteId, item.ordinal)}
        sessionFor={(item) => sessionOf(item, snapshot?.actors ?? [])}
        sessionStatus={session}
        onOpenSession={onOpenSession}
        onSelect={select}
      />
      : <div className="workflow-empty">{snapshot === null || snapshot.run === null ? "正在读取运行…" : "这次运行的定义里没有可显示的流程结构。"}</div>}

    </SplitPane>}
  </section>;
}

/** 横幅（规约 §7.1）：只有一条，首行人话原因，错误码折叠，最多一个主操作。 */
function bannerOf({ error, snapshot, stop, mismatch, stuckRecord, awaiting, gating }: {
  error: ErrorText | null;
  snapshot: CanvasSnapshot | null;
  stop: RunStop | null;
  mismatch: boolean;
  stuckRecord: CanvasNodeSnapshot | undefined;
  awaiting: { label: string; sessionId?: string; more: number; activities: readonly NodeActivity[] } | undefined;
  gating: { step: string; route: string | null; more: number } | undefined;
}): { tone: "danger" | "warn"; title: string; hint?: string; code?: string; detail?: string; action?: "dispose" | "dismiss" | "open-session" | "confirm" } | null {
  const failure = snapshot?.run?.failure;
  // 运行本身的失败原因优先；面板操作的报错另起一行，不盖住它。
  if (error && !failure?.code) return { tone: "danger", ...error, action: stuckRecord && !snapshot?.hasLease ? "dispose" : "dismiss" };
  if (failure?.code) {
    const detail = failure.detail === undefined || failure.detail === null ? undefined
      : typeof failure.detail === "string" ? failure.detail : JSON.stringify(failure.detail);
    // 细节里带着更具体的错误码时按它说明（例如节点会话恢复失败的原因）。
    const specific = detail ? describeError(detail) : null;
    const agent = detail ? agentErrorMessage(detail) : null;
    const text = agent
      ? { title: `Agent 报错：${agent}`, hint: stuckRecord ? "Agent 恢复后，点「去处理」重跑这一步。" : "Agent 恢复后，在节点上点「处置…」重跑这一步。" }
      : specific?.code && specific.code !== failure.code ? specific : describeError(failure.code);
    return {
      tone: "warn",
      title: text.title,
      ...(text.hint ? { hint: text.hint } : {}),
      code: failure.code,
      detail,
      action: stuckRecord && !snapshot?.hasLease ? "dispose" : undefined,
    };
  }
  // Agent 说了什么在会话信息流里看，这里只指个路：哪一步要你、去会话里做什么。
  if (awaiting) {
    const same = awaiting.activities.every((activity) => activity === awaiting.activities[0]);
    return {
      tone: "warn",
      title: awaiting.more > 0
        ? `${awaiting.more + 1} 个节点${same && awaiting.activities[0] === "awaiting" ? "等你在会话里回复" : "要你在会话里处理"}`
        : `「${awaiting.label}」${ACTIVITY_NOTE[awaiting.activities[0]!]}`,
      action: "open-session",
    };
  }
  if (gating) {
    return {
      tone: "warn",
      title: `「${gating.step}」已完成，${gating.route ? `「${gating.route}」` : "继续往下"}之前需要你确认${gating.more > 0 ? `（另有 ${gating.more} 处也在等确认）` : ""}`,
      action: "confirm",
    };
  }
  if (stop) return { tone: "warn", title: stopSentence(stop), ...(stop.reason ? { hint: stop.reason } : {}) };
  if (mismatch) return { tone: "warn", title: "这次运行使用了其他流程版本，画布不渲染其节点。" };
  return null;
}

/** 一轮执行对应的节点会话；兼容只返回角色关联的引擎。 */
function sessionOf(item: CanvasNodeSnapshot, actors: readonly ActorRecord[]): string | undefined {
  if (item.sessionId !== undefined) return item.sessionId ?? undefined;
  return actors.find((actor) => actor.siteId === item.actorSiteId && actor.ordinal === item.actorOrdinal)?.sessionId;
}

