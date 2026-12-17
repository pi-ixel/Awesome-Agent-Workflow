import { describe, expect, it, vi } from "vitest";
import type { WorkflowEvent } from "../../../src/plugins/workflow/engine/protocol.ts";
import { createWorkflowService, type WorkflowServiceDeps } from "../../../src/plugins/workflow/status/workflowService.ts";
import { emptyCanvasSnapshot } from "../../../src/plugins/workflow/status/snapshot.ts";
import { createNodePlans, type NodePlans } from "../../../src/plugins/workflow/status/nodePlans.ts";

/**
 * 引擎线 WorkflowService 的行为面：bindWorkspace 作用域、引擎推来的运行状态
 * （ADR 040：按版本号直接替换，快照只在版本更新时重取）、引擎退出后的对齐、
 * 站点身份解析、reconcile 的 executed 分派、只读会话流缓冲。
 * 引擎客户端以桩驱动（request 记录方法与参数；emit 手动泵事件）。
 */
function harness(options: { plans?: NodePlans; legacyProject?: WorkflowServiceDeps["legacyProject"] } = {}) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  let respond: ((method: string, params: Record<string, unknown>) => unknown) | null = null;
  const client = {
    request: async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
      await Promise.resolve();
      requests.push({ method, params });
      return (respond?.(method, params) ?? null) as T;
    },
    subscribe: (listener: (event: WorkflowEvent) => void) => {
      pump.push(listener);
      return () => {};
    },
    hasActiveRuns: () => false,
    hasActiveRunsFromHost: () => Promise.resolve(false),
  };
  const pump: Array<(event: WorkflowEvent) => void> = [];
  const logger = { debug: vi.fn(), warn: vi.fn() };
  const agentLaunch = vi.fn((...args: [runId?: string]) => { void args; return { command: ["icode", "acp"], mcpServers: [] }; });
  const { service, project, dispose } = createWorkflowService({
    client,
    logger,
    agentLaunch,
    ...options,
  });
  return {
    service, project, dispose, requests, pump, logger, agentLaunch,
    respondWith(fn: (method: string, params: Record<string, unknown>) => unknown) {
      respond = fn;
    },
    emit(event: WorkflowEvent) {
      for (const listener of pump) listener(event);
    },
  };
}

/** 引擎推来的一次运行的新状态（workflow_service.rs `run_changed`）。 */
function runChanged(runId: string, version: number, run: Record<string, unknown>): WorkflowEvent {
  return {
    type: "run-changed",
    runId,
    project: "D:/project",
    version,
    run: { runId, name: "AAW dev", args: null, result: null, failure: null, ...run },
    links: { runId, workflowName: "AAW dev", status: run.status, active: run.active, stopping: run.stopping, links: [
      { sessionId: "s-1", actorName: "设计", nodes: [{ siteId: "ask#1", ordinal: 1, status: "running", label: "设计", turn: "cancelled" }] },
    ] },
  };
}

/** 某个版本的快照应答。 */
function snapshotAt(version: number) {
  return { version, run: { runId: "run-1", name: "AAW dev", status: "running", args: null, result: null, failure: null }, active: true, hasLease: false, retries: [], nodes: [], actors: [] };
}

describe("createWorkflowService", () => {
  it("isolates runs with the same working directory and keeps unassigned history accessible", async () => {
    const group = "//aaw-project/12345678-1234-1234-1234-123456789abc/D%3A%2Fproject";
    let single = false;
    const h = harness({ legacyProject: (project) => single ? { project } : null });
    const owner = { project: group, agentId: "codeagent" };
    const groupRun = { ...snapshotAt(1).run, runId: "group", desktopOwner: owner };
    const oldRun = { ...snapshotAt(1).run, runId: "legacy" };
    h.respondWith((method, params) => {
      if (method === "list" || method === "list-all") return [groupRun, oldRun].map((run) => ({ ...run, project: "D:/project" }));
      if (method === "snapshot" && params.runId === "legacy") return { ...snapshotAt(1), run: oldRun };
      return [];
    });
    h.service.bindWorkspace(group);
    await vi.waitFor(() => expect(h.service.allRuns().map((run) => run.runId)).toEqual(["group"]));
    expect(await h.service.runsAcrossProjects()).toMatchObject([
      { runId: "group", project: group }, { runId: "legacy", unassigned: true },
    ]);
    const legacy = h.service.snapshot("legacy");
    await vi.waitFor(() => expect(legacy.getState()).toMatchObject({ unassigned: true, run: { runId: "legacy" } }));
    await expect(h.service.archiveRun("group", true, "D:/project")).rejects.toThrow("所属项目");
    expect(h.requests.filter((entry) => entry.method === "run-archive")).toEqual([]);
    await h.service.resume("group");
    expect(h.agentLaunch).toHaveBeenLastCalledWith("group", undefined, "codeagent");
    single = true;
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.service.allRuns().map((run) => run.runId)).toEqual(["legacy"]));
    h.dispose();
  });
  it("opens runs at the real project path when the recorded owner is the lowercase comparison key", async () => {
    const h = harness({ legacyProject: () => null });
    const run = { ...snapshotAt(1).run, project: "D:\\Dev\\MyApp", desktopOwner: { project: "d:/dev/myapp", agentId: "codeagent" } };
    h.respondWith((method) => method === "list" || method === "list-all" ? [run] : []);
    h.service.bindWorkspace("D:\\Dev\\MyApp");
    await vi.waitFor(() => expect(h.service.allRuns()).toHaveLength(1));
    expect(await h.service.runsAcrossProjects()).toMatchObject([{ runId: "run-1", project: "D:\\Dev\\MyApp" }]);
    await h.service.resume("run-1");
    const resumed = h.requests.find((item) => item.method === "resume")?.params;
    expect(resumed).toMatchObject({ cwd: "D:\\Dev\\MyApp" });
    expect(resumed).not.toHaveProperty("agentUnconfirmed");
    h.dispose();
  });
  it("marks the agent as unconfirmed for old runs until the user confirms", async () => {
    const h = harness({ legacyProject: (project) => ({ project }) });
    h.respondWith((method) => method === "list" ? [snapshotAt(1).run] : []);
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.service.allRuns()).toHaveLength(1));
    await h.service.resume("run-1");
    await h.service.resume("run-1", { useCurrentAgent: true });
    const [first, second] = h.requests.filter((item) => item.method === "resume");
    expect(first?.params).toMatchObject({ agentUnconfirmed: true });
    expect(second?.params).not.toHaveProperty("agentUnconfirmed");
    h.dispose();
  });
  it("selects the launch configuration using the run being resumed", async () => {
    const h = harness();
    h.service.bindWorkspace("D:/project");
    await h.service.resume("run-original");
    expect(h.agentLaunch).toHaveBeenCalledWith("run-original");
    expect(h.requests.find((item) => item.method === "resume")?.params).toMatchObject({ runId: "run-original", command: ["icode", "acp"] });
    h.dispose();
  });
  it("resumes a run of another project without switching to it", async () => {
    const h = harness({ legacyProject: () => null });
    const run = { ...snapshotAt(1).run, project: "D:/other", desktopOwner: { project: "D:/other", agentId: "codeagent" } };
    h.respondWith((method) => (method === "list-all" ? [run] : []));
    h.service.bindWorkspace("D:/project");
    await h.service.runsAcrossProjects();
    await expect(h.service.resume("run-1")).rejects.toThrow("所属项目");
    await h.service.resume("run-1", { project: "D:/other" });
    expect(h.requests.find((item) => item.method === "resume")?.params).toMatchObject({ runId: "run-1", cwd: "D:/other" });
    h.dispose();
  });
  it("scopes list and snapshot requests to the bound workspace and resets on rebinding", async () => {
    const h = harness();
    h.respondWith((method) => (method === "list" ? [] : null));
    const unbind = h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.requests.some((r) => r.method === "list" && r.params.cwd === "D:/project")).toBe(true));

    const store = h.service.snapshot("run-1");
    expect(store.getState().runId).toBe("");
    h.respondWith((method) => {
      if (method !== "snapshot") return null;
      return {
        run: { runId: "run-1", name: "AAW dev", status: "running", args: null, result: null, failure: null },
        active: true, hasLease: false, retries: [], nodes: [], actors: [],
      };
    });
    h.emit({ type: "run-starting", runId: "run-1" });
    await vi.waitFor(() => expect(store.getState().runId).toBe("run-1"));

    // 重绑到另一工作区：快照流与列表按新作用域重建
    unbind();
    h.service.bindWorkspace("D:/other");
    await vi.waitFor(() => expect(h.requests.some((r) => r.method === "list" && r.params.cwd === "D:/other")).toBe(true));
    h.dispose();
  });

  it("keeps every project's grouping across rapid switches, failed loads and late replies", async () => {
    const h = harness();
    const projects = ["D:/project", "D:/other", "D:/third"];
    const grouped = projects.map((project, index) => ({
      project, runs: [runChanged(`run-${index}`, 1, { status: "running", active: true }).links],
    }));
    let late!: (value: unknown) => void;
    const pending = new Promise((resolve) => { late = resolve; });
    let stable = false;
    h.respondWith((method, params) => {
      if (method === "list") return [];
      if (method === "session-links-others") return grouped.filter((item) => item.project !== params.exclude);
      if (method !== "session-links") return null;
      if (stable && params.cwd === projects[1]) return pending;
      if (stable && params.cwd === projects[2]) throw new Error("暂时不可用");
      return grouped.find((item) => item.project === params.cwd)?.runs ?? [];
    });
    h.service.bindWorkspace(projects[0]!);
    await vi.waitFor(() => expect(h.service.otherSessionLinks()).toHaveLength(2));
    stable = true;
    const visible = () => {
      const active = h.service.sessionLinks();
      return [
        ...h.service.otherSessionLinks().map(({ project, runs }) => [project, runs.length]),
        [active.workspace, active.runs.length],
      ].sort();
    };
    const expected = [...projects].sort().map((path) => [path, 1]);
    const all = vi.fn(() => visible());
    const remove = h.service.subscribe((event) => { if (event.type === "runs-changed") all(); });
    const count = h.requests.filter(({ method }) => method === "session-links-others").length;
    h.service.bindWorkspace(projects[1]!);
    expect(visible()).toEqual(expected);
    await vi.waitFor(() => expect(h.requests.some(({ method, params }) => method === "session-links" && params.cwd === projects[1])).toBe(true));
    h.service.bindWorkspace(projects[2]!);
    await vi.waitFor(() => expect(h.logger.warn).toHaveBeenCalled());
    h.service.bindWorkspace(projects[0]!);
    late([]);
    await vi.waitFor(() => expect(all.mock.calls.length).toBeGreaterThanOrEqual(4));
    expect(visible()).toEqual(expected);
    for (const { value } of all.mock.results) expect(value).toEqual(expected);
    expect(h.requests.filter(({ method }) => method === "session-links-others")).toHaveLength(count);
    remove();
    h.respondWith((method, params) => method === "session-links-others" ? grouped.filter((item) => item.project !== params.exclude) : []);
    await h.service.refresh();
    expect(h.service.sessionLinks().runs).toEqual([]);
    expect(h.service.otherSessionLinks()).toHaveLength(2);
    h.service.bindWorkspace("D:\\other");
    expect(h.service.sessionLinks().runs).toHaveLength(1);
    h.service.bindWorkspace("d:/other");
    expect(h.service.sessionLinks().runs).toHaveLength(1);
    h.dispose();
  });

  it("applies pushed run state directly, without fetching the run list again (ADR 040)", async () => {
    const h = harness();
    h.respondWith((method) => (method === "list" || method === "session-links" ? [] : null));
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.requests.some((r) => r.method === "session-links")).toBe(true));
    const before = h.requests.length;
    const changed: string[] = [];
    h.service.subscribe((event) => { if (event.type === "runs-changed") changed.push(event.type); });
    h.emit(runChanged("run-1", 5, { status: "running", active: true, stopping: true }));
    expect(h.service.runs().map((run) => [run.runId, run.status, run.stopping])).toEqual([["run-1", "running", true]]);
    expect(h.service.sessionLinks().runs).toMatchObject([{ runId: "run-1", stopping: true, links: [{ sessionId: "s-1", nodes: [{ siteId: "ask#1", turn: "cancelled" }] }] }]);
    expect(changed).toHaveLength(1);
    // 乱序到达的旧版本不覆盖新的。
    h.emit(runChanged("run-1", 4, { status: "stopped", active: false }));
    expect(h.service.runs()[0]?.status).toBe("running");
    h.emit(runChanged("run-1", 6, { status: "stopped", active: false }));
    expect(h.service.runs()[0]?.status).toBe("stopped");
    // 其他项目的运行进其他项目的分组。
    h.emit({ ...runChanged("run-9", 1, { status: "running", active: true }), project: "D:/other" });
    expect(h.service.otherSessionLinks()).toMatchObject([{ project: "D:/other", runs: [{ runId: "run-9" }] }]);
    expect(h.service.runs().map((run) => run.runId)).toEqual(["run-1"]);
    h.emit({ type: "run-removed", runId: "run-1" });
    expect(h.service.runs()).toEqual([]);
    await Promise.resolve();
    expect(h.requests.slice(before).filter((r) => r.method === "list" || r.method === "session-links")).toEqual([]);
    h.dispose();
  });

  it("refetches a held snapshot only when the pushed version is newer, one request at a time", async () => {
    const h = harness();
    let version = 1;
    const answers: Array<() => void> = [];
    h.respondWith((method) => {
      if (method !== "snapshot") return [];
      const answered = version;
      return new Promise((resolve) => answers.push(() => resolve(snapshotAt(answered))));
    });
    h.service.bindWorkspace("D:/project");
    const store = h.service.snapshot("run-1");
    store.subscribe(() => {});
    const snapshots = () => h.requests.filter((r) => r.method === "snapshot").length;
    await vi.waitFor(() => expect(snapshots()).toBe(1));
    answers.shift()!();
    await vi.waitFor(() => expect(store.getState().version).toBe(1));
    // 推来的版本不比快照新：不取。
    h.emit(runChanged("run-1", 1, { status: "running", active: true }));
    await Promise.resolve();
    expect(snapshots()).toBe(1);
    // 新版本：取；取的途中又来两次，只在取完后再取一次。
    version = 2;
    h.emit(runChanged("run-1", 2, { status: "running", active: true }));
    await vi.waitFor(() => expect(snapshots()).toBe(2));
    version = 4;
    h.emit(runChanged("run-1", 3, { status: "running", active: true }));
    h.emit(runChanged("run-1", 4, { status: "running", active: true }));
    await Promise.resolve();
    expect(snapshots()).toBe(2);
    answers.shift()!();
    await vi.waitFor(() => expect(snapshots()).toBe(3));
    answers.shift()!();
    await vi.waitFor(() => expect(store.getState().version).toBe(4));
    h.dispose();
  });

  it("shows 正在停止 in a held snapshot at once, without waiting for a refetch", async () => {
    const h = harness();
    h.respondWith((method) => (method === "snapshot" ? snapshotAt(3) : []));
    h.service.bindWorkspace("D:/project");
    const store = h.service.snapshot("run-1");
    store.subscribe(() => {});
    await vi.waitFor(() => expect(store.getState().version).toBe(3));
    const fetched = h.requests.filter((r) => r.method === "snapshot").length;
    // 叫停只改服务内存，版本号不变：直接换进快照，不重取。
    h.emit(runChanged("run-1", 3, { status: "running", active: true, stopping: true }));
    expect(store.getState().run?.stopping).toBe(true);
    expect(store.getState().active).toBe(true);
    h.emit(runChanged("run-1", 3, { status: "stopped", active: false }));
    expect(store.getState().active).toBe(false);
    await Promise.resolve();
    expect(h.requests.filter((r) => r.method === "snapshot")).toHaveLength(fetched);
    h.dispose();
  });

  it("marks runs as no longer executing when the engine exits, then reconnects and realigns", async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.respondWith((method) => (method === "snapshot" ? snapshotAt(1) : method === "list" ? [{ runId: "run-1", status: "stopped", active: false }] : []));
      h.service.bindWorkspace("D:/project");
      const store = h.service.snapshot("run-1");
      store.subscribe(() => {});
      const events: unknown[] = [];
      h.service.subscribe((event) => events.push(event));
      await vi.advanceTimersByTimeAsync(1);
      h.emit(runChanged("run-1", 2, { status: "running", active: true }));
      expect(h.service.sessionLinks().runs[0]?.active).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      const before = h.requests.length;
      h.emit({ type: "service-exit", runId: "", code: 1 });
      // 立刻：不在执行（不停在「运行中」）。
      expect(h.service.sessionLinks().runs[0]?.active).toBe(false);
      expect(h.service.runs()[0]?.active).toBe(false);
      expect(store.getState().active).toBe(false);
      // 稍后：拉起引擎、拉全量对齐。
      await vi.advanceTimersByTimeAsync(400);
      const after = h.requests.slice(before).map((r) => r.method);
      expect(after).toEqual(expect.arrayContaining(["list", "session-links", "snapshot"]));
      expect(h.service.runs()[0]?.status).toBe("stopped");
      // 重新连上之后告诉界面（收起退出提示）。
      await vi.waitFor(() => expect(events).toContainEqual({ type: "service-reconnected", runId: "" }));
      h.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a pushed row when a full fetch that started earlier comes back older", async () => {
    const h = harness();
    let answer!: (rows: unknown[]) => void;
    h.respondWith((method) => (method === "list" ? new Promise((resolve) => { answer = resolve; }) : []));
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.requests.some((r) => r.method === "list")).toBe(true));
    h.emit(runChanged("run-1", 8, { status: "running", active: true }));
    answer([{ runId: "run-1", status: "stopped", active: false, version: 7 }]);
    await vi.waitFor(() => expect(h.requests.some((r) => r.method === "session-links")).toBe(true));
    expect(h.service.runs()[0]?.status).toBe("running");
    h.dispose();
  });

  it("ignores an in-flight run list from the previously selected project", async () => {
    const h = harness();
    let resolveOld!: (runs: unknown[]) => void;
    const oldList = new Promise<unknown[]>((resolve) => { resolveOld = resolve; });
    h.respondWith((method, params) => {
      if (method !== "list") return [];
      return params.cwd === "D:/first"
        ? oldList
        : [{ runId: "current", status: "completed" }];
    });
    h.service.bindWorkspace("D:/first");
    h.service.focusRun("old");
    h.service.requestPanel({ kind: "run", project: "D:/first", runId: "old", returnFilters: { query: "", statuses: [], scope: "project", showArchived: false } });
    const pendingOldRefresh = h.service.refresh();
    h.service.bindWorkspace("D:/second");
    await h.service.refresh();
    expect(h.service.runs().map(({ runId }) => runId)).toEqual(["current"]);
    expect(h.service.takeFocusRun()).toBe("");
    expect(h.service.takePanelRequest("D:/first")).toBeNull();
    resolveOld([{ runId: "old", status: "completed" }]);
    await pendingOldRefresh;
    expect(h.service.runs().map(({ runId }) => runId)).toEqual(["current"]);
    h.dispose();
  });

  // 真机 2026-11-12：侧栏点开会话 → 导航重绑同一工作区 → 面板持有的快照流
  // 被清掉、此后不再随引擎事件刷新（画布停在节点一）。流的生命周期跟随订阅者。
  it("keeps a held snapshot stream live across workspace unbind/rebind", async () => {
    const h = harness();
    let status = "running";
    h.respondWith((method) =>
      method === "snapshot"
        ? { run: { runId: "run-1", name: "AAW dev", status, args: null, result: null, failure: null }, active: true, hasLease: false, retries: [], nodes: [], actors: [] }
        : [],
    );
    let unbind = h.service.bindWorkspace("D:/project");
    const store = h.service.snapshot("run-1");
    const seen: string[] = [];
    store.subscribe((state) => seen.push(state.run?.status ?? ""));
    await vi.waitFor(() => expect(store.getState().run?.status).toBe("running"));

    unbind();
    unbind = h.service.bindWorkspace("D:/project");
    status = "completed";
    h.emit(runChanged("run-1", 2, { status: "completed", active: false }));
    await vi.waitFor(() => expect(store.getState().run?.status).toBe("completed"));
    expect(seen.at(-1)).toBe("completed");
    unbind();
    h.dispose();
  });

  it("pins a stream to its run's project even after switching workspace", async () => {
    const h = harness();
    h.respondWith((method) =>
      method === "snapshot"
        ? { run: { runId: "run-1", name: "AAW dev", status: "running", args: null, result: null, failure: null }, active: true, hasLease: false, retries: [], nodes: [], actors: [] }
        : [],
    );
    h.service.bindWorkspace("D:/project");
    const store = h.service.snapshot("run-1");
    store.subscribe(() => {});
    await vi.waitFor(() => expect(store.getState().runId).toBe("run-1"));
    h.service.bindWorkspace("D:/other");
    const before = h.requests.length;
    h.emit({ ...runChanged("run-1", 2, { status: "running", active: true }), project: "D:/project" });
    // 切项目后的列表刷新也会发请求（list / session-links）：只等快照刷新本身。
    await vi.waitFor(() => expect(h.requests.slice(before).some((r) => r.method === "snapshot")).toBe(true));
    const refresh = h.requests.slice(before).find((r) => r.method === "snapshot");
    expect(refresh?.params).toMatchObject({ runId: "run-1", cwd: "D:/project" });
    h.dispose();
  });

  it("re-attaches an evicted stream when it gains a subscriber again", async () => {
    const h = harness();
    let status = "running";
    h.respondWith((method) =>
      method === "snapshot"
        ? { run: { runId: "run-1", name: "AAW dev", status, args: null, result: null, failure: null }, active: true, hasLease: false, retries: [], nodes: [], actors: [] }
        : [],
    );
    h.service.bindWorkspace("D:/project");
    const store = h.service.snapshot("run-1");
    // React StrictMode：订阅 → 退订（订阅者归零，流被回收）→ 再订阅同一个流。
    store.subscribe(() => {})();
    store.subscribe(() => {});
    status = "completed";
    h.emit(runChanged("run-1", 2, { status: "completed", active: false }));
    await vi.waitFor(() => expect(store.getState().run?.status).toBe("completed"));
    h.dispose();
  });

  it("parses the siteId#ordinal site identity and requires evidence", async () => {
    const h = harness();
    h.service.bindWorkspace("D:/project");
    h.respondWith(() => null);
    await h.service.authorizeRetry("run-1", "world-read#1#2", "已核对记录");
    expect(h.requests.at(-1)).toMatchObject({
      method: "authorize-retry",
      params: { cwd: "D:/project", runId: "run-1", siteId: "world-read#1", ordinal: 2, evidence: "已核对记录" },
    });
    await expect(h.service.authorizeRetry("run-1", "ask#1", "  ")).rejects.toThrow("WORKFLOW_EVIDENCE_REQUIRED");
    await expect(h.service.authorizeRetry("run-1", "no-ordinal", "e")).rejects.toThrow("WORKFLOW_SITE_INVALID");
    await expect(h.service.reconcile("run-1", "ask#1", { executed: true, evidence: "e" })).resolves.toBeUndefined();
    h.dispose();
  });

  it("routes not-executed reconciliation to authorize-retry and executed to reconcile", async () => {
    const h = harness();
    h.service.bindWorkspace("D:/project");
    h.respondWith(() => null);
    const result = { status: "ready" };
    await h.service.reconcile("run-1", "ask#1#3", { executed: true, result, evidence: "evidence" });
    expect(h.requests.at(-1)).toMatchObject({
      method: "reconcile",
      params: { runId: "run-1", siteId: "ask#1", ordinal: 3, evidence: "evidence", result },
    });
    await h.service.reconcile("run-1", "ask#1#3", { executed: false, evidence: "未执行" });
    expect(h.requests.at(-1)).toMatchObject({
      method: "authorize-retry",
      params: { siteId: "ask#1", ordinal: 3, evidence: "未执行" },
    });
    h.dispose();
  });

  it("manages runs over the engine and hides archived runs from lists and session groups", async () => {
    const h = harness();
    h.respondWith((method) => {
      if (method === "list") return [
        { runId: "kept", title: "保留", status: "completed", args: { workflowId: "w", workflowRevision: "r" } },
        { runId: "old", title: "旧的", status: "stopped", archivedAt: 5, args: { workflowId: "w", workflowRevision: "r" } },
      ];
      if (method === "session-links") return [{ runId: "kept", links: [] }, { runId: "old", archived: true, links: [] }];
      return null;
    });
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.service.allRuns()).toHaveLength(2));
    expect(h.service.runs().map((run) => run.runId)).toEqual(["kept"]);
    // 已归档的运行仍在会话关联里，带标记：侧栏据此把它的会话隐去。
    await vi.waitFor(() => expect(h.service.sessionLinks().runs.map((run) => [run.runId, run.archived ?? false])).toEqual([["kept", false], ["old", true]]));

    await h.service.renameRun("kept", "新标题");
    await h.service.archiveRun("kept", true);
    await h.service.deleteRun("old");
    expect(h.requests.filter((r) => r.method.startsWith("run-")).map((r) => [r.method, r.params])).toEqual([
      ["run-rename", { cwd: "D:/project", runId: "kept", title: "新标题" }],
      ["run-archive", { cwd: "D:/project", runId: "kept", archived: true }],
      ["run-delete", { cwd: "D:/project", runId: "old" }],
    ]);
    h.dispose();
  });

  it("refreshes session links of other projects together with the current one", async () => {
    const h = harness();
    h.respondWith((method) => {
      if (method === "list") return [];
      if (method === "session-links") return [];
      if (method === "session-links-others") return [
        { project: "D:/other", runs: [{ runId: "o1", workflowName: "W", status: "running", active: true, links: [{ sessionId: "s-9", actorName: "实现", nodes: [] }] }] },
        { runs: [] },
      ];
      return null;
    });
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.service.otherSessionLinks()).toHaveLength(1));
    expect(h.requests.find((r) => r.method === "session-links-others")?.params).toEqual({ exclude: "D:/project" });
    expect(h.service.otherSessionLinks()[0]!.project).toBe("D:/other");
    expect(h.service.otherSessionLinks()[0]!.runs[0]!.links[0]!.sessionId).toBe("s-9");
    h.dispose();
  });

  it("still groups node sessions of every project when no project is open", async () => {
    const h = harness();
    h.respondWith((method) => method === "session-links-others"
      ? [{ project: "D:/other", runs: [{ runId: "o1", workflowName: "W", status: "completed", active: false, links: [{ sessionId: "s-9", actorName: "实现", nodes: [] }] }] }]
      : null);
    h.service.bindWorkspace(null);
    await vi.waitFor(() => expect(h.service.otherSessionLinks()).toHaveLength(1));
    expect(h.requests.find((r) => r.method === "session-links-others")?.params).toEqual({ exclude: "" });
    expect(h.requests.some((r) => r.method === "list")).toBe(false);
    h.dispose();
  });

  it("reads runs of every project and manages another project's run in that project", async () => {
    const h = harness();
    h.respondWith((method) => {
      if (method === "list-all") return [
        { runId: "a", title: "这里", status: "completed", project: "D:/project", args: { workflowId: "w", workflowRevision: "r" } },
        { runId: "b", title: "那里", status: "running", project: "D:/other", args: { workflowId: "w", workflowRevision: "r" } },
        { runId: "c", title: "缺项目", status: "running", args: { workflowId: "w", workflowRevision: "r" } },
      ];
      return null;
    });
    h.service.bindWorkspace("D:/project");
    const all = await h.service.runsAcrossProjects();
    expect(all.map((run) => [run.runId, run.project])).toEqual([["a", "D:/project"], ["b", "D:/other"]]);
    await h.service.archiveRun("b", true, "D:/other");
    expect(h.requests.find((r) => r.method === "run-archive")?.params).toEqual({ cwd: "D:/other", runId: "b", archived: true });
    h.dispose();
  });
  it("exports, previews and imports workflow packages", async () => {
    const h = harness();
    h.respondWith((method, params) => {
      if (method === "workflow-export") return { format: "aaw-workflow-package/1", id: params.id, files: {} };
      if (method === "workflow-import") return { id: "shared", meta: null, diagnostics: [], scripts: ["s.py"] };
      return null;
    });
    expect(JSON.parse(await h.service.exportWorkflow("aaw-dev"))).toMatchObject({ id: "aaw-dev" });
    const preview = await h.service.importWorkflow('{"format":"aaw-workflow-package/1","files":{}}', { preview: true });
    expect(preview).toEqual({ id: "shared", meta: null, diagnostics: [], scripts: ["s.py"] });
    expect(h.requests.find((r) => r.method === "workflow-import")?.params).toEqual({ package: { format: "aaw-workflow-package/1", files: {} }, preview: true });
    await expect(h.service.importWorkflow("not json")).rejects.toThrow("WORKFLOW_PACKAGE_INVALID");
    await h.service.trustScripts("shared");
    expect(h.requests.at(-1)).toEqual({ method: "workflow-trust", params: { id: "shared" } });
    h.dispose();
  });
  it("keeps the latest ACP plan of each node round", () => {
    const values = new Map<string, string>();
    const plans = createNodePlans({ getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } });
    const h = harness({ plans });
    h.project({
      type: "acp-event", runId: "run-1", actor: "ask#1@1", instance: { siteId: "ask#1", ordinal: 2 },
      event: { type: "plan", sessionId: "session-1", entries: [{ content: "读需求", priority: "high", status: "in_progress" }] },
    });
    expect(h.service.nodePlan("run-1", "ask#1", 2)).toEqual([{ content: "读需求", status: "in_progress" }]);
    expect(h.service.nodePlan("run-1", "ask#1", 1)).toBeNull();
    h.dispose();
  });

  it("forwards node session events to the run view and stops after dispose", async () => {
    await Promise.resolve();
    const h = harness();
    const events: WorkflowEvent[] = [];
    h.service.subscribe((event) => events.push(event));
    h.project({ type: "acp-session-created", runId: "run-1", actor: "ask#1@1", sessionId: "session-1", persona: "需求确认" });
    h.project({
      type: "acp-event",
      runId: "run-1",
      actor: "ask#1@1",
      instance: { siteId: "ask#1", ordinal: 1 },
      event: { type: "agent_message_chunk", sessionId: "session-1", text: "你好" },
    });
    expect(events.filter((event) => event.type === "acp-event")).toHaveLength(1);
    expect(events.filter((event) => event.type === "acp-session-created")).toHaveLength(1);
    h.dispose();
    const after = events.length;
    h.project({
      type: "acp-event",
      runId: "run-1",
      actor: "ask#1@1",
      instance: { siteId: "ask#1", ordinal: 2 },
      event: { type: "agent_message_chunk", sessionId: "session-1", text: "再次" },
    });
    expect(events.length).toBe(after);
  });

  it("exposes an empty snapshot stream placeholder before the engine answers", async () => {
    const h = harness();
    h.service.bindWorkspace("D:/project");
    const store = h.service.snapshot("run-9");
    expect(store.getState()).toEqual(emptyCanvasSnapshot());
    expect(store.getInitialState()).toEqual(emptyCanvasSnapshot());
    h.dispose();
    // dispose 后 isActive 翻转，动作方法拒绝执行
    expect(h.service.isActive()).toBe(false);
    await expect(h.service.stop("run-1")).rejects.toThrow("disposed");
  });
});

describe("session links for the sidebar groups", () => {
  it("fetches session-links with the run list for the bound workspace and parses it tolerantly", async () => {
    const h = harness();
    h.respondWith((method) => {
      if (method === "list") return [];
      if (method === "session-links") {
        return [
          { runId: "run-1", workflowName: "AAW dev", status: "running", active: true, links: [
            { sessionId: "s-1", actorName: "设计", nodes: [{ siteId: "ask#2", ordinal: 1, status: "completed", label: "设计" }, { siteId: "ask#4", ordinal: 2, status: "running", label: "设计修正", turn: "completed", submitted: "yes" }] },
            { sessionId: "", actorName: "无会话" },
          ] },
          { runId: "" },
          "junk",
        ];
      }
      return null;
    });
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.service.sessionLinks().runs).toHaveLength(1));
    expect(h.requests.find((r) => r.method === "session-links")?.params).toEqual({ cwd: "D:/project" });
    const links = h.service.sessionLinks();
    expect(links.workspace).toBe("D:/project");
    expect(links.runs[0]).toEqual({
      runId: "run-1", workflowName: "AAW dev", title: "AAW dev", status: "running", active: true,
      links: [{ sessionId: "s-1", actorName: "设计", nodes: [
        { siteId: "ask#2", ordinal: 1, status: "completed", label: "设计" },
        { siteId: "ask#4", ordinal: 2, status: "running", label: "设计修正", turn: "completed" },
      ] }],
    });
    // 切项目：旧项目的关联立即清掉。
    h.service.bindWorkspace("D:/other");
    expect(h.service.sessionLinks()).toEqual({ workspace: "D:/other", runs: [] });
    h.dispose();
  });

  it("keeps the run list when session-links fails", async () => {
    const h = harness();
    h.respondWith((method) => {
      if (method === "list") return [{ runId: "run-1", name: "AAW dev", status: "running", args: null, result: null, failure: null }];
      if (method === "session-links") throw new Error("boom");
      return null;
    });
    h.service.bindWorkspace("D:/project");
    await vi.waitFor(() => expect(h.service.runs()).toHaveLength(1));
    expect(h.service.sessionLinks().runs).toEqual([]);
    expect(h.logger.warn).toHaveBeenCalledWith("运行会话关联刷新失败", { reason: "boom" });
    h.dispose();
  });

  it("remembers a focus-run request until the panel takes it", () => {
    const h = harness();
    const events: WorkflowEvent[] = [];
    h.service.subscribe((event) => events.push(event));
    h.service.focusRun("run-9");
    expect(events).toContainEqual({ type: "focus-run", runId: "run-9" });
    expect(h.service.takeFocusRun()).toBe("run-9");
    expect(h.service.takeFocusRun()).toBe("");
    h.dispose();
  });
});

it("lets only the destination panel consume a pending cross-project run request", () => {
  const h = harness();
  const request = {
    kind: "run",
    project: "D:/work/target",
    runId: "run-9",
    returnFilters: { query: "设计", statuses: [], scope: "all", showArchived: false },
  } as const;
  h.service.requestPanel(request);
  expect(h.service.takePanelRequest("D:/work/source")).toBeNull();
  expect(h.service.takePanelRequest("D:/work/target")).toEqual(request);
  expect(h.service.takePanelRequest("D:/work/target")).toBeNull();
  h.dispose();
});
