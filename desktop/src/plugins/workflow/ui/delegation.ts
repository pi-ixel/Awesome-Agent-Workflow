/**
 * 把一件事交给工作流做（`workflowUi.delegate`）：给别的插件列出可用的工作流、
 * 启动和停止一次运行，并说清它做到哪一步、最后交出了什么。
 *
 * - 说法与运行面板、侧栏一致（status/nodeActivity.ts、ui/sessionGroups.ts）；
 * - 不限当前打开的项目；流程怎么走仍由工作流自己管。
 */
import { createStore } from "zustand/vanilla";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { CanvasSnapshot, DelegatedRun, DelegatedOutcome, RunSessionLinks, WorkflowDelegation, WorkflowEntry, WorkflowOption, WorkflowService, WorkflowSummary } from "../types.ts";
import { agentErrorMessage, errorLine } from "../status/errorText.ts";
import { ACTIVITY_WORD, needsYou } from "../status/nodeActivity.ts";
import type { SessionLookup } from "../status/snapshot.ts";
import { summarizeRun } from "./runSummary.ts";
import { AWAITING_CONFIRM_CHIP, BLOCKED_CHIP, linkActivity } from "./sessionGroups.ts";

/** 最后一次变化过去多久，才认为结果已经收齐。 */
const OUTCOME_QUIET_MS = 500;
const OUTCOME_LIMIT_MS = 5000;
/** 正在停止的运行，等它停下再继续。 */
const STOPPING_LIMIT_MS = 10_000;

/** 需求放进哪个输入；没有地方放，或还缺别的必填项时不能这样启动。 */
function requirementInput(entry: WorkflowEntry) {
  const texts = entry.inputs.filter((input) => input.kind === "text");
  const target = texts.find((input) => input.required) ?? texts[0];
  return target && entry.inputs.every((input) => input === target || !input.required) ? target : null;
}

/** 写一段需求就能启动的起点。 */
export function delegationOptions(workflows: readonly WorkflowSummary[]): readonly WorkflowOption[] {
  return workflows.flatMap(({ id, meta }) =>
    (meta?.entries ?? []).filter(requirementInput).map((entry) => ({
      workflowId: id,
      entry: entry.id,
      name: meta!.entries.length > 1 ? `${meta!.name}：${entry.label}` : meta!.name,
      description: entry.description || meta!.description,
    })));
}

/** 某一步最后一轮没有做完：和运行面板横幅上的「去处理」同一个条件。 */
const isStuck = ({ links }: RunSessionLinks) => links.some(({ nodes }) =>
  nodes.some((node) => (node.status === "running" || node.status === "failed") &&
    !nodes.some((other) => other.siteId === node.siteId && other.ordinal > node.ordinal)));

/** 一次运行现在的情况。 */
export function delegatedRunOf(run: RunSessionLinks, session?: SessionLookup): DelegatedRun {
  const sessionIds = run.links.map((link) => link.sessionId);
  const nodes = run.links.flatMap((link) => link.nodes);
  const last = nodes.at(-1)?.label ?? "";
  if (!run.active) {
    if (run.status === "waiting") return { kind: "waiting", step: last, label: AWAITING_CONFIRM_CHIP, sessionIds };
    if (run.status === "blocked") return { kind: "waiting", step: last, label: BLOCKED_CHIP, sessionIds };
    if (run.status === "completed") return { kind: "completed", step: "", label: "", sessionIds };
    if (run.status === "failed" || run.failed) return { kind: "failed", step: last, label: "", sessionIds, ...(isStuck(run) ? { isStuck: true } : {}) };
    return { kind: "stopped", step: last, label: run.status === "stopped" ? "停止" : "中断", sessionIds };
  }
  if (run.stopping) return { kind: "stopping", step: last, label: "", sessionIds };
  for (const link of run.links) {
    const activity = linkActivity(link, true, session);
    const node = link.nodes.find((item) => item.status === "running");
    if (needsYou(activity) && node)
      return { kind: "waiting", step: node.label, label: ACTIVITY_WORD[activity!], sessionId: link.sessionId, sessionIds };
  }
  const running = [...new Set(nodes.filter((node) => node.status === "running").map((node) => node.label))];
  return { kind: "running", step: running.join("、"), label: "", sessionIds };
}

function outcomeOf(snapshot: CanvasSnapshot): DelegatedOutcome {
  const summary = summarizeRun(snapshot, Date.now());
  // 同一步跑了几轮时，以最后一轮的结论为准。
  const conclusions = new Map<string, string>();
  for (const step of summary?.steps ?? [])
    if (step.conclusion) {
      conclusions.delete(step.label);
      conclusions.set(step.label, step.conclusion.text);
    }
  const last = [...conclusions.values()].at(-1) ?? "";
  const failure = snapshot.run?.failure;
  const detail = typeof failure?.detail === "string" ? failure.detail : "";
  return {
    text: summary?.handoff?.text ?? last,
    evidence: [...conclusions].map(([step, text]) => `${step}：${text}`).join("；"),
    reason: failure ? agentErrorMessage(detail) ?? errorLine(detail || failure.code) : "",
  };
}

export function createWorkflowDelegation(deps: {
  readonly workflow: WorkflowService;
  readonly sessionLookup: () => SessionLookup | undefined;
  readonly openRun: (project: string, runId: string) => void;
  readonly openSession: (project: string, sessionId: string, runId: string) => void;
}) {
  const { workflow } = deps;
  const options = createStore<readonly WorkflowOption[]>(() => []);
  let library: readonly WorkflowSummary[] = [];
  /** 记录已经删掉的运行。 */
  const removed = new Set<string>();

  const statusOf = (runId: string): DelegatedRun | undefined => {
    if (removed.has(runId)) return { kind: "gone", step: "", label: "", sessionIds: [] };
    const run = [workflow.sessionLinks().runs, ...workflow.otherSessionLinks().map(({ runs }) => runs)]
      .flat().find((item) => item.runId === runId);
    return run && delegatedRunOf(run, deps.sessionLookup());
  };

  /** 有变化就再看一次，直到条件成立或等够了。 */
  const until = (isReady: () => boolean, limitMs: number) => new Promise<void>((resolve) => {
    if (isReady()) return resolve();
    const finish = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const stop = workflow.subscribe(() => { if (isReady()) finish(); });
    const timer = setTimeout(finish, limitMs);
  });

  const delegate: WorkflowDelegation = {
    options,
    statusOf,
    subscribe(listener) {
      const stopEvents = workflow.subscribe((event) => {
        if (event.type === "run-removed" && event.runId) removed.add(event.runId);
        if (event.type === "runs-changed" || event.type === "run-removed") listener();
      });
      const stopSessions = workflow.sessionActivity?.subscribe(listener);
      return () => {
        stopEvents();
        stopSessions?.();
      };
    },
    async start({ project, workflowId, entry, text, title }) {
      const target = library.find((item) => item.id === workflowId)?.meta?.entries.find((item) => item.id === entry);
      const input = target && requirementInput(target);
      if (!input) throw new Error("这个工作流已经不能用了");
      const request = { workflowId, entry, inputs: { [input.name]: text }, title, workspacePath: project };
      try {
        const report = await workflow.preflight(request);
        const failed = report.items.find((item) => item.status === "fail");
        if (failed) throw new Error(`${failed.label}，${errorLine(failed.message)}${failed.hint ? `。${failed.hint}` : ""}`);
        const warnings = report.items.filter((item) => item.status === "warn");
        const { runId } = await workflow.start(request, {
          ...(report.revision ? { revision: report.revision } : {}),
          ...(report.configuration ? { configuration: report.configuration } : {}),
          acceptedWarnings: warnings.map((item) => item.id),
        });
        return { runId, warnings: warnings.map((item) => `${item.label}：${errorLine(item.message)}`) };
      } catch (cause) {
        throw new Error(errorLine(cause), { cause });
      }
    },
    async resume(project, runId) {
      // 应用重新启动后，运行属于哪个项目要从记录里读出来；顺便确认它还在。
      const runs = await workflow.runsAcrossProjects();
      if (!runs.some((run) => run.runId === runId && pathKey(run.project) === pathKey(project))) {
        removed.add(runId);
        throw new Error("这次运行的记录已经删除");
      }
      await until(() => statusOf(runId)?.kind !== "stopping", STOPPING_LIMIT_MS);
      await workflow.resume(runId, { project }).catch((cause: unknown) => {
        throw new Error(errorLine(cause), { cause });
      });
    },
    stop: (runId) => workflow.stop(runId),
    open(project, runId) {
      const run = statusOf(runId);
      if (run?.sessionId) deps.openSession(project, run.sessionId, runId);
      else deps.openRun(project, runId);
    },
    outcome: (runId) => new Promise((resolve) => {
      const snapshot = workflow.snapshot(runId);
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        clearTimeout(quiet);
        clearTimeout(limit);
        stop();
        resolve(outcomeOf(snapshot.getState()));
      };
      const settle = () => {
        clearTimeout(quiet);
        const { run, active } = snapshot.getState();
        if (run && !active) quiet = setTimeout(finish, OUTCOME_QUIET_MS);
      };
      const stop = snapshot.subscribe(settle);
      const limit = setTimeout(finish, OUTCOME_LIMIT_MS);
      settle();
    }),
  };
  return {
    delegate,
    setLibrary(next: readonly WorkflowSummary[]) {
      library = next;
      options.setState(delegationOptions(next), true);
    },
  };
}
