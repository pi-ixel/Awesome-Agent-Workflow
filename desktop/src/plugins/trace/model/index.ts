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
export interface Tool {
  block: Block;
  ref: Ref;
  result?: { block: Block; ref: Ref };
  duration?: number;
  approx: boolean;
  agent?: string;
}
export function toolLocation(tool: Tool) {
  return tool.ref.row.at + ":" + tool.block.index;
}
export interface Step {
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
  step: Step;
  tool: Tool;
  path: string;
  op: string;
}
export interface Agent {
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
export function buildTrace(streams: ReadonlyMap<string, Stream>) {
  const rounds = new Map<string, Round>(),
    steps: Step[] = [],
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
  const main = streams.get("main");
  const anchors = new Map<string, RecordSummary | null>();
  for (const row of main?.rows ?? [])
    if (
      row.type === "user" &&
      row.isUserPrompt &&
      !row.isCompactSummary &&
      !row.isVisibleInTranscriptOnly &&
      !row.isSidechain
    )
      unique(anchors, row.promptId, row);
  for (const [id, row] of anchors)
    if (row)
      rounds.set(id, {
        id,
        title: row.title || "用户输入",
        user: { source: "main", row },
        started: Number.isFinite(time(row)) ? time(row) : undefined,
        steps: [],
        compressed: false,
      });
  for (const [source, stream] of streams) {
    if (source === "obs") continue;
    const side = source !== "main",
      nodes = new Map<string, RecordSummary | null>(),
      owners = new Map<string, string>();
    const input = stream.rows.find(
      (r) =>
        r.type === "user" &&
        !r.isCompactSummary &&
        !r.isVisibleInTranscriptOnly,
    );
    const childPrompt = input?.promptId;
    const childRound =
      childPrompt && rounds.has(childPrompt) ? childPrompt : undefined;
    const agent: Agent | undefined = side
      ? {
          id: source.slice(6),
          file: stream.file,
          user: input ? { source, row: input } : undefined,
          steps: [],
          round: childRound,
        }
      : undefined;
    if (agent) agents.push(agent);
    for (const row of stream.rows) unique(nodes, row.uuid, row);
    function owner(row: RecordSummary): string {
      if (side) return childRound ?? "";
      const visited = new Set<string>();
      let node: RecordSummary | null | undefined = row,
        id = "";
      while (node) {
        if (node.uuid) {
          if (visited.has(node.uuid) || nodes.get(node.uuid) !== node) break;
          const cached = owners.get(node.uuid);
          if (cached !== undefined) {
            id = cached;
            break;
          }
          visited.add(node.uuid);
        }
        if (node.promptId && anchors.get(node.promptId) === node) {
          id = node.promptId;
          break;
        }
        const parent: string | undefined =
          node.parentUuid ?? node.logicalParentUuid;
        node = parent ? nodes.get(parent) : null;
      }
      for (const key of visited) owners.set(key, id);
      return id;
    }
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
        round = rounds.get(owner(row)) ?? orphan;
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
        round.compressed = true;
        continue;
      }
      if (row.type === "user") {
        for (const b of row.blocks ?? [])
          if (b.type === "tool_result")
            unique(results, b.tool_use_id, { block: b, ref });
        continue;
      }
      if (row.type !== "assistant") continue;
      const id = JSON.stringify([
        source,
        round.id,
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
        if (
          result &&
          (!result.ref.row.promptId ||
            !step.round ||
            result.ref.row.promptId === step.round)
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
          tool.agent = tool.result?.block.agentId;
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
  for (const step of steps) {
    if (step.title === "模型调用" && step.tools[0]?.block.name)
      step.title = step.tools[0].block.name;
    for (const tool of step.tools) {
      if (
        tool.agent &&
        !agents.some((a) => a.id === tool.agent && a.round === step.round)
      )
        tool.agent = undefined;
    }
  }
  for (const agent of agents)
    if (!agent.round && agent.steps.length) orphan.steps.push(...agent.steps);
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
