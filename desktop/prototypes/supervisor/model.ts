/** 迭代 1 的交互模型：跟进项、派发与排队、模拟会话。只在内存里运行，不连接 Agent。 */
import { createStore } from "zustand/vanilla";
import { createSessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import type { SessionItem } from "../../src/plugins/project/conversation/types.ts";

export const repo = "D:/dev/aaw-desktop";
export const site = "D:/dev/company-site";
export const agentKey =
  '["opencode",{"command":["opencode","acp"],"cwd":null}]';
export const projectName = (path: string | null) =>
  path ? path.slice(path.lastIndexOf("/") + 1) : "未选项目";

export type Status =
  | "proposed"
  | "queued"
  | "running"
  | "attention"
  | "review"
  | "paused"
  | "done";
export type Attention = "permission" | "failed" | "unsent";
/** 派发出去的会话接下来怎么表现（演示用）。 */
export type Behavior =
  "normal" | "permission" | "fail" | "unsent" | "silent" | "hold";

export interface TraceEntry {
  readonly at: number;
  readonly text: string;
  readonly kind: "plan" | "user" | "session" | "system";
  readonly isIntervention?: boolean;
}

export interface FollowUp {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly criteria: string;
  readonly project: string | null;
  readonly reason: string;
  readonly origin: string;
  readonly taskId: string | null;
  readonly status: Status;
  readonly attention?: Attention;
  /** 最新进展、等待的问题或停下的原因。 */
  readonly note: string;
  readonly result?: {
    readonly text: string;
    readonly evidence?: string;
    readonly reported: boolean;
  };
  readonly approved?: {
    readonly at: number;
    readonly goal: string;
    readonly criteria: string;
  };
  readonly sessionId: string | null;
  /** 应用退出时中断：还没决定怎么办之前，仍占着项目。 */
  readonly interrupted?: boolean;
  readonly outcome?: "completed" | "dropped";
  readonly trace: readonly TraceEntry[];
  readonly createdAt: number;
}

export interface Draft {
  readonly title: string;
  readonly goal?: string;
  readonly criteria?: string;
  readonly project?: string | null;
  readonly reason?: string;
  readonly origin?: string;
  readonly taskId?: string | null;
}

export type Filter =
  | { readonly kind: "all" | "need" | "active" | "done" }
  | { readonly kind: "project"; readonly path: string };

export interface ModelState {
  readonly items: readonly FollowUp[];
  readonly filter: Filter;
  /** 打开的详情：跟进项 ID；"new" 是新建。 */
  readonly detail: string | null;
  readonly error: string;
  readonly readonly: boolean;
  readonly chatOpen: boolean;
  readonly chatWidth?: number;
  readonly selectedSession: string | null;
  readonly highlighted: string | null;
  /** 演示设置。 */
  readonly behavior: Behavior;
  readonly failNextSave: boolean;
  readonly sessionsCreated: number;
}

export interface SimSession {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly store: ReturnType<typeof createSessionStore>;
  readonly status: "running" | "waiting" | "failed" | "completed" | "cancelled";
  readonly unread: boolean;
}

export const groupOf = (item: FollowUp): "need" | "active" | "done" =>
  item.status === "done"
    ? "done"
    : item.status === "running" || item.status === "queued"
      ? "active"
      : "need";

export function statusText(item: FollowUp): string {
  switch (item.status) {
    case "proposed":
      return "等你确认";
    case "queued":
      return "排队中";
    case "running":
      return "运行中";
    case "attention":
      return item.attention === "permission"
        ? "等你处理"
        : item.attention === "failed"
          ? "出错"
          : "未发出";
    case "review":
      return "待你验收";
    case "paused":
      return item.interrupted ? "已中断" : "已暂停";
    case "done":
      return item.outcome === "completed" ? "已完成" : "已放弃";
  }
}

const initial: ModelState = {
  items: [],
  filter: { kind: "all" },
  detail: null,
  error: "",
  readonly: false,
  chatOpen: true,
  selectedSession: null,
  highlighted: null,
  behavior: "normal",
  failNextSave: false,
  sessionsCreated: 0,
};

const entry = (
  kind: TraceEntry["kind"],
  text: string,
  isIntervention = false,
): TraceEntry => ({
  at: Date.now(),
  kind,
  text,
  ...(isIntervention ? { isIntervention } : {}),
});

export function createModel() {
  const store = createStore<ModelState>(() => initial);
  const sessions = createStore<{ list: readonly SimSession[] }>(() => ({
    list: [],
  }));
  const timers = new Map<string, Set<ReturnType<typeof setTimeout>>>();
  let sequence = 0;
  let epoch = 0;
  let onCompleted: (item: FollowUp) => void = () => {};
  let onLinked: (item: FollowUp, session: SimSession) => void = () => {};

  const get = (id: string) =>
    store.getState().items.find((item) => item.id === id);
  const session = (id: string | null) =>
    sessions.getState().list.find((item) => item.id === id);

  const write = (
    id: string,
    patch: Partial<FollowUp>,
    ...trace: TraceEntry[]
  ) =>
    store.setState(({ items }) => ({
      items: items.map((item) =>
        item.id === id
          ? { ...item, ...patch, trace: [...item.trace, ...trace] }
          : item,
      ),
    }));

  /** 人或 Supervisor 的改动：先更新界面再保存，保存失败时撤回。 */
  function guarded(change: () => void): boolean {
    const state = store.getState();
    if (state.readonly) {
      store.setState({ error: "跟进项记录无法读取，当前只能查看" });
      return false;
    }
    if (state.failNextSave) {
      const before = state.items;
      store.setState({ failNextSave: false });
      change();
      setTimeout(() => {
        stopAll();
        store.setState({
          items: before,
          detail: null,
          error: "没有保存：磁盘空间不足。已撤回这次改动",
        });
      }, 500);
      return false;
    }
    store.setState({ error: "" });
    change();
    return true;
  }

  function later(id: string, ms: number, action: () => void) {
    const started = epoch;
    const timer = setTimeout(() => {
      timers.get(id)?.delete(timer);
      if (started === epoch) action();
    }, ms);
    const set = timers.get(id) ?? new Set();
    set.add(timer);
    timers.set(id, set);
  }
  function stop(id: string) {
    for (const timer of timers.get(id) ?? []) clearTimeout(timer);
    timers.delete(id);
  }
  function stopAll() {
    for (const id of [...timers.keys()]) stop(id);
  }

  // ---- 模拟会话 ----
  const patchSession = (id: string | null, patch: Partial<SimSession>) => {
    sessions.setState(({ list }) => ({
      list: list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
    const target = session(id);
    if (target && patch.status)
      target.store.setState({ isAgentRunning: patch.status === "running" });
  };
  const push = (id: string | null, item: Record<string, unknown>) =>
    session(id)?.store.setState((state) => ({
      items: [
        ...state.items,
        {
          id: `m-${++sequence}`,
          createdAt: new Date().toISOString(),
          ...item,
        } as unknown as SessionItem,
      ],
    }));
  const say = (id: string | null, text: string) =>
    push(id, { kind: "assistant", text, isStreaming: false });
  const tool = (id: string | null, title: string) =>
    push(id, {
      kind: "tool",
      toolCallId: `tc-${sequence}`,
      toolName: title,
      title,
      toolKind: "other",
      status: "completed",
      rawInput: {},
      rawOutput: null,
      inputSummary: "",
      resultSummary: "",
      startedAt: Date.now(),
      endedAt: Date.now(),
    });

  function addSession(title: string, project: string): SimSession {
    const created: SimSession = {
      id: `s-${++sequence}`,
      title,
      project,
      store: createSessionStore(),
      status: "running",
      unread: false,
    };
    sessions.setState(({ list }) => ({ list: [created, ...list] }));
    store.setState(({ sessionsCreated }) => ({
      sessionsCreated: sessionsCreated + 1,
    }));
    return created;
  }

  // ---- 会话状态带来的变化（程序更新，不唤醒 Supervisor） ----
  function report(id: string, text: string) {
    const item = get(id);
    if (item?.status !== "running" || item.note === text) return;
    tool(item.sessionId, `汇报进展：${text}`);
    write(id, { note: text }, entry("session", `汇报进展：${text}`));
  }
  function needPermission(id: string) {
    const item = get(id);
    if (item?.status !== "running") return;
    stop(id);
    patchSession(item.sessionId, { status: "waiting" });
    write(
      id,
      {
        status: "attention",
        attention: "permission",
        note: "请求运行命令：npm install",
      },
      entry("session", "请求授权：npm install"),
    );
  }
  function fail(id: string) {
    const item = get(id);
    if (item?.status !== "running") return;
    stop(id);
    patchSession(item.sessionId, { status: "failed" });
    push(item.sessionId, {
      kind: "system",
      level: "error",
      text: "模型服务连接超时",
    });
    write(
      id,
      {
        status: "attention",
        attention: "failed",
        note: "模型服务连接超时",
      },
      entry("session", "执行出错：模型服务连接超时"),
    );
  }
  function finish(id: string, reported = true) {
    const item = get(id);
    if (item?.status !== "running") return;
    stop(id);
    const reply = `已完成「${item.title}」。改动集中在 2 个文件，没有影响其他功能。`;
    if (reported) tool(item.sessionId, "汇报结果");
    say(item.sessionId, reply);
    patchSession(item.sessionId, { status: "completed", unread: true });
    write(
      id,
      {
        status: "review",
        attention: undefined,
        note: "",
        result: reported
          ? {
              text: "已处理，改动 2 个文件",
              evidence: "测试 42 项全部通过",
              reported,
            }
          : { text: reply, reported },
      },
      entry(
        "session",
        reported
          ? "汇报结果：已处理，测试 42 项全部通过"
          : "会话停下，没有汇报",
      ),
    );
  }

  function play(id: string, behavior: Behavior) {
    if (behavior === "hold") {
      later(id, 900, () => report(id, "正在查看相关代码"));
      return;
    }
    if (behavior !== "silent") {
      later(id, 1200, () => report(id, "已找到原因，正在修改"));
      later(id, 3600, () => report(id, "修改完成，正在运行测试"));
    }
    later(
      id,
      behavior === "permission" || behavior === "fail" ? 2600 : 6000,
      () =>
        behavior === "permission"
          ? needPermission(id)
          : behavior === "fail"
            ? fail(id)
            : finish(id, behavior !== "silent"),
    );
  }

  // ---- 派发与排队 ----
  /** 占着这个项目的工作：已开始、未结束且未暂停的跟进项，或正在运行的普通会话。 */
  function blocker(
    id: string,
    project: string | null,
  ): { readonly title: string } | undefined {
    const { items } = store.getState();
    const item = items.find(
      (other) =>
        other.id !== id &&
        other.project === project &&
        (other.status === "running" ||
          other.status === "attention" ||
          other.status === "review" ||
          (other.status === "paused" && other.interrupted === true)),
    );
    if (item) return item;
    const owned = new Set(items.map((other) => other.sessionId));
    return sessions
      .getState()
      .list.find(
        (other) =>
          other.project === project &&
          other.status === "running" &&
          !owned.has(other.id),
      );
  }

  function launch(id: string, why: string) {
    const item = get(id);
    if (!item?.project) return;
    const { behavior } = store.getState();
    const existing = session(item.sessionId);
    const current = existing ?? addSession(item.title, item.project);
    patchSession(current.id, { status: "running", unread: false });
    write(
      id,
      {
        status: "running",
        attention: undefined,
        interrupted: undefined,
        sessionId: current.id,
        note: existing ? "正在继续" : "正在启动会话",
      },
      entry("system", existing ? `${why}，在原会话继续` : `${why}，新建会话`),
    );
    const next = get(id)!;
    if (!existing) onLinked(next, current);
    if (behavior === "unsent") {
      store.setState({ behavior: "normal" });
      patchSession(current.id, { status: "cancelled" });
      write(
        id,
        {
          status: "attention",
          attention: "unsent",
          note: "会话已建立，但连接中断，内容没有发出",
        },
        entry("system", "内容没有发出：连接中断"),
      );
      return;
    }
    push(current.id, {
      kind: "user",
      text: existing
        ? "继续刚才的工作。"
        : `${next.goal || next.title}\n\n完成标准：${next.criteria}`,
    });
    play(id, behavior);
  }

  function start(id: string, isImmediate = false) {
    const item = get(id);
    if (!item || (item.status !== "proposed" && item.status !== "queued"))
      return;
    if (!item.project) return;
    guarded(() => {
      const approval =
        item.status === "proposed"
          ? [entry("user", "确认开始")]
          : [entry("user", "不再等待，立即开始")];
      write(
        id,
        {
          approved: item.approved ?? {
            at: Date.now(),
            goal: item.goal || item.title,
            criteria: item.criteria,
          },
        },
        ...approval,
      );
      enqueue(id, isImmediate);
    });
  }
  function enqueue(id: string, isImmediate: boolean) {
    const item = get(id)!;
    const ahead = isImmediate ? undefined : blocker(id, item.project);
    if (ahead)
      write(
        id,
        { status: "queued", note: ahead.title },
        entry("system", `同项目的「${ahead.title}」还在进行，开始排队`),
      );
    else launch(id, "开始");
  }

  let pumping = false;
  /** 项目空出来后，按先后顺序自动开始排队的跟进项。 */
  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      for (const item of [...store.getState().items].reverse()) {
        if (get(item.id)?.status !== "queued") continue;
        const ahead = blocker(item.id, item.project);
        if (!ahead) launch(item.id, "前面的工作已结束，自动开始");
        else if (ahead.title !== item.note)
          write(item.id, { note: ahead.title });
      }
    } finally {
      pumping = false;
    }
  }
  store.subscribe((next, previous) => {
    if (next.items !== previous.items) pump();
  });
  sessions.subscribe(pump);

  // ---- 人和 Supervisor 共用的操作 ----
  function create(draft: Draft, by: "user" | "supervisor"): string {
    const id = `f-${++sequence}`;
    const item: FollowUp = {
      id,
      title: draft.title,
      goal: draft.goal ?? "",
      criteria: draft.criteria || "相关测试通过，并说明改了什么",
      project: draft.project ?? null,
      reason: draft.reason ?? "",
      origin: draft.origin ?? "你手动新建",
      taskId: draft.taskId ?? null,
      status: "proposed",
      note: "",
      sessionId: null,
      createdAt: Date.now(),
      trace: [
        entry(
          by === "user" ? "user" : "plan",
          by === "user" ? "新建跟进项" : "Supervisor 整理成跟进项",
        ),
      ],
    };
    guarded(() =>
      store.setState(({ items, filter }) => ({
        items: [item, ...items],
        highlighted: id,
        // 当前筛选看不到新建的这条时，回到全部。
        filter:
          filter.kind === "need" ||
          (filter.kind === "project" && filter.path === item.project)
            ? filter
            : { kind: "all" },
      })),
    );
    later("highlight", 2400, () => store.setState({ highlighted: null }));
    return id;
  }
  function edit(
    id: string,
    patch: Partial<Pick<FollowUp, "title" | "goal" | "criteria" | "project">>,
  ) {
    const item = get(id);
    if (!item || (item.status !== "proposed" && item.status !== "queued"))
      return;
    const names = {
      title: "名称",
      goal: "目标",
      criteria: "完成标准",
      project: "项目",
    };
    const changed = (Object.keys(patch) as (keyof typeof names)[]).filter(
      (key) => patch[key] !== item[key],
    );
    if (!changed.length) return;
    guarded(() =>
      write(
        id,
        {
          ...patch,
          // 排队中改了内容：确认过的内容跟着更新，发出去的就是看到的。
          ...(item.approved
            ? {
                approved: {
                  at: Date.now(),
                  goal: patch.goal ?? item.goal,
                  criteria: patch.criteria ?? item.criteria,
                },
              }
            : {}),
        },
        entry(
          "user",
          `修改${changed.map((key) => names[key]).join("、")}`,
          Boolean(item.approved),
        ),
      ),
    );
  }
  function pause(id: string) {
    const item = get(id);
    if (item?.status !== "running" && item?.status !== "attention") return;
    guarded(() => {
      stop(id);
      patchSession(item.sessionId, { status: "cancelled" });
      write(
        id,
        { status: "paused", attention: undefined, note: item.note },
        entry("user", "暂停，会话已停止", true),
      );
    });
  }
  function resume(id: string) {
    const item = get(id);
    if (item?.status !== "paused") return;
    guarded(() => {
      write(id, { interrupted: undefined }, entry("user", "继续执行"));
      enqueue(id, false);
    });
  }
  function retry(id: string) {
    const item = get(id);
    if (item?.status !== "attention") return;
    guarded(() => {
      write(
        id,
        {},
        entry("user", item.attention === "unsent" ? "重新发送" : "重试"),
      );
      const target = session(item.sessionId);
      // 没发出去过内容时，重发的是完整内容，仍用同一个会话。
      patchSession(item.sessionId, { status: "running" });
      if (target && item.attention === "unsent")
        push(item.sessionId, {
          kind: "user",
          text: `${item.goal || item.title}\n\n完成标准：${item.criteria}`,
        });
      write(id, {
        status: "running",
        attention: undefined,
        note: "正在处理",
      });
      play(id, "normal");
    });
  }
  function answer(id: string, isAllowed: boolean) {
    const item = get(id);
    if (item?.attention !== "permission") return;
    guarded(() => {
      write(
        id,
        { status: "running", attention: undefined, note: "正在处理" },
        entry(
          "user",
          isAllowed ? "允许运行 npm install" : "拒绝运行 npm install",
          !isAllowed,
        ),
      );
      patchSession(item.sessionId, { status: "running" });
      play(id, "normal");
    });
  }
  function complete(id: string) {
    const item = get(id);
    if (item?.status !== "review") return;
    guarded(() => {
      patchSession(item.sessionId, { unread: false });
      write(
        id,
        { status: "done", outcome: "completed" },
        entry("user", "验收通过，完成"),
      );
      onCompleted(get(id)!);
    });
  }
  function drop(id: string) {
    const item = get(id);
    if (!item || item.status === "done") return;
    guarded(() => {
      stop(id);
      if (item.status === "running" || item.status === "attention")
        patchSession(item.sessionId, { status: "cancelled" });
      write(
        id,
        { status: "done", outcome: "dropped", attention: undefined },
        entry(
          "user",
          item.sessionId ? "放弃，会话和已有改动保留" : "放弃",
          Boolean(item.sessionId),
        ),
      );
    });
  }
  /** 人直接在会话里发消息。 */
  function message(sessionId: string, text: string) {
    push(sessionId, { kind: "user", text });
    const item = store
      .getState()
      .items.find((other) => other.sessionId === sessionId);
    patchSession(sessionId, { status: "running", unread: false });
    if (!item || item.status === "done") {
      setTimeout(() => {
        if (session(sessionId)?.status !== "running") return;
        say(sessionId, "好的，已按你说的处理。");
        patchSession(sessionId, { status: "completed" });
      }, 2500);
      return;
    }
    stop(item.id);
    write(
      item.id,
      {
        status: "running",
        attention: undefined,
        interrupted: undefined,
        note: "正在按你的消息处理",
      },
      entry("user", `在会话里追加消息：${text}`, true),
    );
    play(item.id, "normal");
  }
  function cancelSession(sessionId: string) {
    const item = store
      .getState()
      .items.find((other) => other.sessionId === sessionId);
    if (item && item.status !== "done") pause(item.id);
    else patchSession(sessionId, { status: "cancelled" });
  }
  function openSession(sessionId: string) {
    patchSession(sessionId, { unread: false });
    store.setState({ selectedSession: sessionId, detail: null });
  }

  /** 模拟应用退出再打开：运行中的中断，不自动重新派发。 */
  function restart() {
    epoch++;
    stopAll();
    sessions.setState(({ list }) => ({
      list: list.map((item) =>
        item.status === "running" ? { ...item, status: "cancelled" } : item,
      ),
    }));
    for (const item of sessions.getState().list)
      item.store.setState({ isAgentRunning: false });
    store.setState(({ items }) => ({
      detail: null,
      error: "",
      items: items.map((item) =>
        item.status === "running" || item.status === "attention"
          ? {
              ...item,
              status: "paused",
              attention: undefined,
              interrupted: true,
              note: "应用退出时中断",
              trace: [...item.trace, entry("system", "应用退出，会话中断")],
            }
          : item,
      ),
    }));
  }

  function reset() {
    epoch++;
    stopAll();
    // 先清跟进项再清会话，避免排队的被顺带启动。
    store.setState({ ...initial, chatOpen: store.getState().chatOpen });
    sessions.setState({ list: [] });
  }

  /** 直接摆好一个场景里的跟进项；已开始的会同时建好会话。 */
  function seed(
    draft: Draft & { readonly at?: number },
    status: Status,
    patch: Partial<FollowUp> = {},
  ): string {
    const at = draft.at ?? Date.now() - 600_000;
    const id = `f-${++sequence}`;
    const isStarted = status !== "proposed" && status !== "queued";
    let sessionId: string | null = null;
    if (isStarted && draft.project) {
      const created = addSession(draft.title, draft.project);
      sessionId = created.id;
      push(sessionId, {
        kind: "user",
        text: `${draft.goal || draft.title}\n\n完成标准：${draft.criteria ?? ""}`,
      });
      patchSession(sessionId, {
        status:
          status === "running"
            ? "running"
            : status === "attention"
              ? patch.attention === "permission"
                ? "waiting"
                : "failed"
              : status === "paused"
                ? "cancelled"
                : "completed",
        unread: status === "review",
      });
      if (status === "review" || status === "done")
        say(sessionId, `已完成「${draft.title}」，测试 42 项全部通过。`);
    }
    const trace: TraceEntry[] = [
      { at, kind: "plan", text: "Supervisor 整理成跟进项" },
    ];
    if (isStarted)
      trace.push(
        { at: at + 30_000, kind: "user", text: "确认开始" },
        { at: at + 31_000, kind: "system", text: "开始，新建会话" },
      );
    const hasResult = status === "review" || patch.outcome === "completed";
    if (hasResult)
      trace.push({
        at: at + 300_000,
        kind: "session",
        text: "汇报结果：已处理，测试 42 项全部通过",
      });
    if (patch.outcome === "completed")
      trace.push({ at: at + 400_000, kind: "user", text: "验收通过，完成" });
    const item: FollowUp = {
      id,
      title: draft.title,
      goal: draft.goal ?? "",
      criteria: draft.criteria ?? "相关测试通过，并说明改了什么",
      project: draft.project ?? null,
      reason: draft.reason ?? "",
      origin: draft.origin ?? `你说：${draft.title}`,
      taskId: draft.taskId ?? null,
      status,
      note: "",
      sessionId,
      createdAt: at,
      trace,
      ...(hasResult
        ? {
            result: {
              text: "已处理，改动 2 个文件",
              evidence: "测试 42 项全部通过",
              reported: true,
            },
          }
        : {}),
      ...patch,
    };
    store.setState(({ items }) => ({ items: [item, ...items] }));
    if (sessionId) onLinked(item, session(sessionId)!);
    return id;
  }

  return {
    seed,
    store,
    sessions,
    get,
    session,
    create,
    edit,
    start,
    pause,
    resume,
    retry,
    answer,
    complete,
    drop,
    message,
    cancelSession,
    openSession,
    restart,
    reset,
    blocker,
    sim: { report, needPermission, fail, finish },
    addSession,
    patchSession,
    push,
    say,
    bind(hooks: {
      readonly onCompleted: typeof onCompleted;
      readonly onLinked: typeof onLinked;
    }) {
      onCompleted = hooks.onCompleted;
      onLinked = hooks.onLinked;
    },
  };
}

export type Model = ReturnType<typeof createModel>;
