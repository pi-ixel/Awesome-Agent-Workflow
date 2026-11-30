import type {
  Block,
  RecordSummary,
  TraceSource,
} from "../../../contracts/trace/types.ts";
export interface Stream {
  file: TraceSource;
  rows: RecordSummary[];
  offset: number;
  partial: boolean;
}
export interface Ref {
  source: string;
  row: RecordSummary;
}
export type TraceStatus =
  "success" | "failed" | "cancelled" | "running" | "unknown";
export function outcome(value: unknown): TraceStatus {
  switch (value) {
    case "ok":
    case "completed":
    case "success":
      return "success";
    case "failed":
    case "error":
    case "errored":
    case "timed_out":
    case "invalid_arguments":
    case "rejected":
      return "failed";
    case "cancelled":
    case "canceled":
    case "interrupted":
      return "cancelled";
    default:
      return "unknown";
  }
}
export interface Tool {
  status?: TraceStatus;
  runtimeIds?: string[];
  hasArgs?: boolean;
  block: Block;
  ref: Ref;
  result?: { block: Block; ref: Ref };
  duration?: number;
  approx: boolean;
  agent?: string;
}
export function toolStatus(
  tool: Tool,
  active: ReadonlySet<string> | undefined,
): TraceStatus {
  const status =
    tool.status ??
    (tool.result
      ? tool.result.block.is_error
        ? "failed"
        : "success"
      : "unknown");
  if (
    status === "unknown" &&
    [tool.block.id, ...(tool.runtimeIds ?? [])].some(
      (id) => id && active?.has(id),
    )
  )
    return "running";
  return status;
}
export function toolLocation(tool: Tool) {
  return tool.ref.row.at + ":" + tool.block.index;
}
export interface Step {
  status?: TraceStatus;
  id: string;
  round: string;
  source: string;
  rows: Ref[];
  title: string;
  tools: Tool[];
  metric?: RecordSummary;
  usage?: RecordSummary["usage"];
  model?: string;
  provider?: string;
  start?: number;
}
export interface Round {
  number?: number;
  replies?: Ref[];
  id: string;
  title: string;
  user?: Ref;
  steps: Step[];
  compressed: boolean;
  context?: number;
  started?: number;
  ended?: number;
  totals?: ReturnType<typeof tokenTotals>;
}
// A missing message id leaves the individual call visible, but cannot establish a non-duplicated total.
export function tokenTotals(steps: readonly Step[]) {
  if (!steps.length) return undefined;
  const seen = new Set<string>();
  let input = 0,
    output = 0;
  for (const step of steps) {
    const id = step.rows[0]?.row.messageId;
    if (
      !id ||
      step.usage?.input_tokens == null ||
      step.usage.output_tokens == null
    )
      return undefined;
    const key = metricKey(step.source, id);
    if (seen.has(key)) return undefined;
    seen.add(key);
    input += step.usage.input_tokens;
    output += step.usage.output_tokens;
  }
  return { input, output, total: input + output };
}
export interface FileOp {
  confirmedChange?: boolean;
  step: Step;
  tool: Tool;
  path: string;
  op: string;
}
export interface Agent {
  status?: TraceStatus;
  id: string;
  file: TraceSource;
  user?: Ref;
  steps: Step[];
  round?: string;
}
const time = (row: RecordSummary) =>
  row.timestamp ? Date.parse(row.timestamp) : NaN;
function unique<T>(
  index: Map<string, T | null>,
  key: string | undefined,
  value: T,
) {
  if (key) index.set(key, index.has(key) ? null : value);
}
function metricKey(source: string, id: string) {
  return JSON.stringify([source, id]);
}
function indexMainRounds(rows: RecordSummary[]) {
  const rounds = new Map<string, Round>();
  const nodes = new Map<string, RecordSummary | null>();
  const candidates = new Set<RecordSummary>();
  for (const row of rows) {
    unique(nodes, row.uuid, row);
    if (
      row.type !== "user" ||
      !row.isUserPrompt ||
      !row.promptId ||
      row.isCompactSummary ||
      row.isVisibleInTranscriptOnly ||
      row.isSidechain
    )
      continue;
    candidates.add(row);
    if (!rounds.has(row.promptId))
      rounds.set(row.promptId, {
        id: row.promptId,
        title: row.title || "用户输入",
        user: { source: "main", row },
        started: Number.isFinite(time(row)) ? time(row) : undefined,
        steps: [],
        compressed: false,
      });
  }
  const owners = new Map<RecordSummary, string>();
  function owner(row: RecordSummary): string {
    const visited = new Set<RecordSummary>();
    let node: RecordSummary | null | undefined = row;
    let id = "";
    while (node) {
      if (node.uuid && nodes.get(node.uuid) !== node) break;
      const cached = owners.get(node);
      if (cached !== undefined) {
        id = cached;
        break;
      }
      if (visited.has(node)) break;
      visited.add(node);
      if (node.promptId && rounds.get(node.promptId)?.user?.row === node) {
        id = node.promptId;
        break;
      }
      const parent: string | undefined =
        node.parentUuid ?? node.logicalParentUuid;
      node = parent ? nodes.get(parent) : undefined;
    }
    // 注入行须能回溯到同轮首条输入；挂在其他轮次上的重复候选不能借用那一轮。
    for (const entry of [...visited].reverse()) {
      if (candidates.has(entry) && entry.promptId !== id) id = "";
      owners.set(entry, id);
    }
    return id;
  }
  const ambiguous = new Set<string>();
  for (const row of candidates) {
    if (row.promptId && owner(row) !== row.promptId)
      ambiguous.add(row.promptId);
  }
  return { rounds, owner, ambiguous };
}
export function buildTrace(streams: ReadonlyMap<string, Stream>) {
  const { rounds, owner, ambiguous } = indexMainRounds(
    streams.get("main")?.rows ?? [],
  );
  const steps: Step[] = [],
    files: FileOp[] = [],
    agents: Agent[] = [];
  const orphan: Round = {
    id: "",
    title: "未归属",
    steps: [],
    compressed: false,
  };
  const metrics = new Map<string, RecordSummary>(),
    durations = new Map<string, number>(),
    snapshots = new Map<string, RecordSummary>();
  for (const row of streams.get("obs")?.rows ?? []) {
    const owner = row.agent_id === "main" ? "main" : "agent-" + row.agent_id;
    if (row.type === "query-metrics" && row.message_id) {
      const key = metricKey(owner, row.message_id),
        old = metrics.get(key);
      if (!old || (row.request_seq ?? 0) >= (old.request_seq ?? 0))
        metrics.set(key, row);
    } else if (
      row.type === "tool-metrics" &&
      row.tool_use_id &&
      typeof row.duration_ms === "number"
    )
      durations.set(metricKey(owner, row.tool_use_id), row.duration_ms);
    else if (row.type === "context-snapshot" && row.request_seq != null)
      snapshots.set(metricKey(owner, String(row.request_seq)), row);
  }
  const agentResults = new Map<string, Block | null>();
  const compactSources = new Set<string>();
  for (const [source, stream] of streams) {
    if (source === "obs") continue;
    const side = source !== "main";
    const input = stream.rows.find(
      (r) =>
        r.type === "user" &&
        !r.isCompactSummary &&
        !r.isVisibleInTranscriptOnly,
    );
    const childPrompt = input?.promptId;
    const childRound =
      childPrompt && rounds.has(childPrompt) && !ambiguous.has(childPrompt)
        ? childPrompt
        : undefined;
    const agent: Agent | undefined = side
      ? {
          id: source.slice(6),
          status: outcome(stream.file.meta?.status),
          file: stream.file,
          user: input ? { source, row: input } : undefined,
          steps: [],
          round: childRound,
        }
      : undefined;
    if (agent) agents.push(agent);
    const groups = new Map<string, Step>(),
      calls = new Map<string, Tool | null>(),
      results = new Map<string, { block: Block; ref: Ref } | null>();
    for (const row of stream.rows) {
      if (
        (!side && row.isSidechain) ||
        row.isCompactSummary ||
        row.isVisibleInTranscriptOnly
      )
        continue;
      const ref = { source, row },
        round = rounds.get(side ? (childRound ?? "") : owner(row)) ?? orphan;
      const at = time(row);
      if (
        !side &&
        round !== orphan &&
        round.started != null &&
        at >= round.started
      ) {
        round.ended = Math.max(round.ended ?? round.started, at);
      }
      if (row.type === "system" && row.subtype === "compact_boundary") {
        if (side) compactSources.add(source);
        else round.compressed = true;
        continue;
      }
      if (row.type === "user") {
        for (const b of row.blocks ?? [])
          if (b.type === "tool_result") {
            unique(results, b.tool_use_id, { block: b, ref });
            unique(agentResults, b.agentId, b);
          }
        continue;
      }
      if (row.type !== "assistant") continue;
      const id = JSON.stringify([
        source,
        side ? (childPrompt ?? "") : round.id,
        row.messageId ?? row.uuid ?? row.at,
      ]);
      let step = groups.get(id);
      if (!step) {
        const metric = row.messageId
          ? metrics.get(metricKey(source, row.messageId))
          : undefined;
        step = {
          id,
          source,
          round: round.id,
          rows: [],
          tools: [],
          title: "模型调用",
          metric,
          start: time(row),
        };
        groups.set(id, step);
        steps.push(step);
        if (agent) agent.steps.push(step);
        else round.steps.push(step);
        if (!side && metric) {
          const snap =
            metric.request_seq != null
              ? snapshots.get(metricKey(source, String(metric.request_seq)))
              : undefined;
          const value = snap?.usage_percent ?? metric.context_usage_percent;
          if (value != null) round.context = value;
        }
      }
      step.rows.push(ref);
      if (!step.model && row.model) step.model = row.model;
      if (!step.provider && row._cac_providerId)
        step.provider = row._cac_providerId;
      if (row.usage) step.usage = { ...step.usage, ...row.usage };
      for (const block of row.blocks ?? []) {
        if (step.title === "模型调用" && block.title) step.title = block.title;
        if (block.type !== "tool_use") continue;
        const tool: Tool = { block, ref, approx: false };
        step.tools.push(tool);
        unique(calls, block.id, tool);
      }
    }
    for (const step of groups.values())
      for (const tool of step.tools) {
        const id = tool.block.id;
        const confirmed = id && calls.get(id) === tool ? id : undefined;
        const result = confirmed ? results.get(confirmed) : undefined;
        const prompt = side ? childPrompt : step.round;
        if (
          result &&
          (!result.ref.row.promptId ||
            !prompt ||
            result.ref.row.promptId === prompt)
        )
          tool.result = result;
        if (confirmed)
          tool.duration = durations.get(metricKey(source, confirmed));
        if (tool.duration == null && tool.result) {
          const elapsed = time(tool.result.ref.row) - time(tool.ref.row);
          if (Number.isFinite(elapsed) && elapsed >= 0) {
            tool.duration = elapsed;
            tool.approx = true;
          }
        }
        if (tool.block.name === "Agent")
          tool.agent = tool.result?.block.is_error
            ? undefined
            : tool.result?.block.agentId;
        const path = tool.block.path,
          name = tool.block.name;
        if (path && (name === "Read" || name === "Write" || name === "Edit"))
          files.push({
            step,
            tool,
            path,
            op:
              name === "Read"
                ? "读取"
                : name === "Edit"
                  ? "修改"
                  : tool.result?.block.writeType === "create"
                    ? "创建"
                    : "写入",
          });
      }
  }
  const agentsById = new Map(agents.map((a) => [a.id, a]));
  // 从已知轮次的调用向下确认子代理，顺序与各日志文件的加载顺序无关。
  const confirmedSteps = steps.filter((s) => s.round);
  for (const step of confirmedSteps) {
    for (const tool of step.tools) {
      const child = tool.agent && agentsById.get(tool.agent);
      if (
        !child ||
        child.round ||
        child.user?.row.promptId !== step.round ||
        agentResults.get(child.id) !== tool.result?.block
      )
        continue;
      child.round = step.round;
      for (const s of child.steps) {
        s.round = step.round;
        confirmedSteps.push(s);
      }
    }
  }
  for (const step of steps) {
    if (step.title === "模型调用" && step.tools[0]?.block.name)
      step.title = step.tools[0].block.name;
    for (const tool of step.tools) {
      if (
        tool.agent &&
        (!step.round ||
          agentsById.get(tool.agent)?.round !== step.round ||
          agentResults.get(tool.agent) !== tool.result?.block)
      )
        tool.agent = undefined;
    }
  }
  for (const agent of agents) {
    if (compactSources.has(agent.file.name))
      (rounds.get(agent.round ?? "") ?? orphan).compressed = true;
    if (!agent.round && agent.steps.length) orphan.steps.push(...agent.steps);
  }
  for (const round of rounds.values()) round.totals = tokenTotals(round.steps);
  files.sort((a, b) => time(a.tool.ref.row) - time(b.tool.ref.row));
  return {
    rounds: [...rounds.values()],
    orphan,
    steps,
    files,
    agents,
    hasMetrics: streams.has("obs"),
  };
}
export type TraceModel = ReturnType<typeof buildTrace>;
