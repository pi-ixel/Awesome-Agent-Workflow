import type {
  SessionTraceArchive,
  Block,
} from "../../../contracts/trace/types.ts";
import {
  type Agent,
  type Round,
  type Ref,
  type Step,
  type Tool,
  type TraceModel,
  tokenTotals,
  outcome,
} from "../model/index.ts";
import {
  argumentPath,
  fields,
  instant,
  list,
  messages,
  num,
  str,
  type Fields,
} from "./values.ts";

export function parseChrysTrace(
  archive: SessionTraceArchive,
  fingerprint: string,
) {
  const details: unknown[] = [];
  const orphan: Round = {
    id: "",
    title: "未归属",
    steps: [],
    compressed: false,
  };
  const model: TraceModel = {
    rounds: [],
    orphan,
    steps: [],
    files: [],
    agents: [],
    hasMetrics: false,
  };
  const rounds = new Map<string, Round>();
  const byNumber = new Map<number, Round>();
  const opening = new Map<string, Round>();
  const agents = new Map<string, Agent>();
  const exchanges = new Map<string, Step>();
  type Call = { step: Step; tool: Tool };
  const calls = new Map<string, Map<string, Call>>();
  const bindings = new Map<Agent, string[]>();
  const events = archive.events.map(fields);
  const main = fields(fields(archive.snapshot).state);
  const key = (source: string, id: string) => JSON.stringify([source, id]);
  function ref(
    source: string,
    value: unknown,
    type: string,
    timestamp?: string,
  ): Ref {
    const at = details.length;
    details.push(value);
    return { source, row: { at, fingerprint, type, timestamp } };
  }
  function registerRound(id: string | undefined, number: number | undefined) {
    if (number == null || !Number.isSafeInteger(number) || number < 1) return;
    const existing = id ? rounds.get(id) : undefined;
    if (existing) return existing;
    const found = byNumber.get(number);
    if (found && (!id || found.id === id)) return found;
    const round: Round = {
      id: id ?? "turn-" + number,
      number,
      title: "用户输入",
      steps: [],
      compressed: false,
    };
    rounds.set(round.id, round);
    byNumber.set(number, round);
    model.rounds.push(round);
    return round;
  }
  function markOpening(turn: Fields, at?: unknown) {
    const round = registerRound(str(turn.turn_id), num(turn.turn_number));
    if (!round) return;
    round.started ??= instant(at);
    for (const id of [turn.user_message_id, turn.opening_item_id])
      if (str(id)) opening.set(String(id), round);
  }
  for (const row of list(fields(main.chrys_trajectory).turn_log))
    markOpening(fields(row));
  for (const e of events) {
    const p = fields(e.payload);
    if (e.event_type === "turn.started")
      markOpening({ ...p, turn_id: e.turn_id ?? p.turn_id }, e.occurred_at);
    if (e.event_type === "turn.finished") {
      const round = rounds.get(String(e.turn_id));
      if (round) round.ended = instant(e.occurred_at);
    }
  }
  function addAgent(id: string) {
    let agent = agents.get(id);
    if (!agent) {
      agent = {
        id,
        file: {
          name: "agent-" + id,
          size: 0,
          created: null,
          modified: null,
          meta: {},
        },
        steps: [],
      };
      agents.set(id, agent);
      model.agents.push(agent);
    }
    return agent;
  }
  function stepFor(
    source: string,
    round: Round,
    ids: (string | undefined)[],
    title: string,
  ) {
    for (const id of ids) {
      const existing = id && exchanges.get(key(source, id));
      if (existing) return existing;
    }
    const step: Step = {
      id: key(source, ids.find(Boolean) ?? "row-" + model.steps.length),
      source,
      round: round.id,
      title,
      tools: [],
      rows: [],
    };
    model.steps.push(step);
    if (source === "main") round.steps.push(step);
    else agents.get(source.slice(6))?.steps.push(step);
    for (const id of ids) if (id) exchanges.set(key(source, id), step);
    return step;
  }
  function findCall(
    source: string,
    ids: (string | undefined)[],
    round?: string,
  ) {
    for (const id of ids) {
      if (!id) continue;
      const options = calls.get(key(source, id));
      if (!options) continue;
      const item = round
        ? options.get(round)
        : options.size === 1
          ? options.values().next().value
          : undefined;
      if (item) return item;
    }
  }
  function callFor(
    source: string,
    round: Round,
    ids: (string | undefined)[],
    name: string | undefined,
    parent?: Step,
  ) {
    let item = findCall(source, ids, parent?.round || round.id);
    if (!item) {
      const step = parent ?? stepFor(source, round, [], name ?? "工具调用");
      const tool: Tool = {
        ref: ref(source, undefined, "tool_use"),
        block: { type: "tool_use", index: 0, name },
        approx: false,
        status: "unknown",
      };
      item = { step, tool };
      step.tools.push(tool);
    }
    item.tool.block.name ??= name;
    item.tool.hasArgs ??= false;
    for (const id of ids) {
      if (!id) continue;
      const k = key(source, id),
        options = calls.get(k) ?? new Map<string, Call>();
      options.set(item.step.round, item);
      calls.set(k, options);
    }
    return item;
  }
  function eventSource(e: Fields) {
    const actor = fields(e.actor);
    if (actor.role === "main") return "main";
    const id = str(actor.invocation_id) ?? str(actor.actor_id);
    if (actor.role === "sub_agent" && id) return addAgent(id).file.name;
  }
  const finished = new Set<Tool>();
  // 生命周期先建立归属，子代理或工具的结束事件可以晚于下一轮。
  for (const e of events) {
    const p = fields(e.payload),
      id = str(p.invocation_id);
    if (
      !id ||
      (e.event_type !== "sub_agent.started" &&
        e.event_type !== "sub_agent.finished")
    )
      continue;
    const a = addAgent(id),
      meta = a.file.meta!;
    if (e.event_type === "sub_agent.started") {
      a.round = rounds.get(String(e.turn_id))?.id;
      meta.agentType = str(p.agent_profile) ?? str(p.tool_name);
      meta.startTime = instant(e.occurred_at);
      const parent =
        str(p.parent_tool_operation_id) ?? str(e.parent_operation_id);
      if (parent) bindings.set(a, [parent]);
    } else {
      a.status = outcome(p.status);
      meta.endTime = instant(e.occurred_at);
    }
  }
  for (const e of events) {
    if (
      e.event_type !== "model.exchange.started" &&
      e.event_type !== "model.exchange.finished"
    )
      continue;
    const source = eventSource(e),
      op = str(e.operation_id);
    if (!source || !op) continue;
    const p = fields(e.payload),
      round = rounds.get(String(e.turn_id)) ?? orphan;
    const s = stepFor(source, round, [op], "模型调用");
    const attempt = str(p.request_attempt_id);
    if (attempt) exchanges.set(key(source, attempt), s);
    s.model = str(p.response_model) ?? str(p.request_model) ?? s.model;
    s.provider = str(p.provider) ?? s.provider;
    const finishedAt = instant(e.occurred_at);
    const elapsed = num(p.duration_ms);
    s.start ??=
      instant(p.started_at) ??
      (e.event_type === "model.exchange.started"
        ? finishedAt
        : finishedAt != null && elapsed != null && elapsed >= 0
          ? finishedAt - elapsed
          : undefined);
    if (e.event_type === "model.exchange.finished") {
      s.status = outcome(p.outcome);
      const usage = fields(fields(p.usage).normalized);
      s.usage = {
        input_tokens: num(usage.input_total),
        output_tokens: num(usage.output_total),
        cache_read_input_tokens: num(usage.cache_read),
      };
      s.metric = {
        at: 0,
        type: "metric",
        fingerprint,
        duration_ms: num(p.duration_ms),
      };
    } else s.status ??= "unknown";
    if (!s.rows.length) {
      const r = ref(source, undefined, "assistant", str(e.occurred_at));
      r.row.messageId = op;
      s.rows.push(r);
    }
  }
  for (const e of events) {
    if (
      e.event_type !== "tool.operation.started" &&
      e.event_type !== "tool.operation.finished"
    )
      continue;
    const source = eventSource(e),
      op = str(e.operation_id);
    if (!source || !op) continue;
    const p = fields(e.payload),
      round = rounds.get(String(e.turn_id)) ?? orphan;
    const parent =
      str(p.parent_model_operation_id) ?? str(e.parent_operation_id);
    const { tool } = callFor(
      source,
      round,
      [op, str(p.call_item_id), str(p.result_item_id)],
      str(p.tool_name),
      parent ? exchanges.get(key(source, parent)) : undefined,
    );
    tool.ref.row.timestamp ??= str(e.occurred_at);
    tool.runtimeIds ??= [op];
    if (e.event_type === "tool.operation.finished") {
      finished.add(tool);
      tool.status = outcome(p.outcome);
      tool.duration = num(p.duration_ms);
    }
  }
  function addMessages(state: Fields, source: string, agent?: Agent) {
    const results: { ids: (string | undefined)[]; c: Fields; round: Round }[] =
      [];
    for (const m of messages(state)) {
      const props = fields(m.additional_properties),
        id =
          str(props._chrys_analytics_item_id) ?? str(props._chrys_message_id);
      const round =
        (agent
          ? rounds.get(agent.round ?? "")
          : (opening.get(id ?? "") ??
            rounds.get(String(props._turn_id)) ??
            registerRound(str(props._turn_id), num(props._turn)))) ?? orphan;
      const contents = list(m.contents).map((c) =>
        typeof c === "string" ? { type: "text", text: c } : fields(c),
      );
      const body = contents
        .filter((c) => c.type === "text")
        .map((c) => str(c.text))
        .filter(Boolean)
        .join("\n");
      const ts = str(props._chrys_created_at);
      if (m.role === "user" && body) {
        const r = ref(source, body, "user", ts);
        if (agent) agent.user ??= r;
        else if (round !== orphan && !round.user) {
          round.user = r;
          round.title = body.slice(0, 100);
        } else if (round === orphan) {
          const s = stepFor(source, round, [], "用户输入");
          r.row.blocks = [{ index: 0, type: "text" }];
          s.rows.push(r);
        }
      }
      let step: Step | undefined;
      const attempt = str(props._chrys_request_attempt_id),
        op = str(props._chrys_operation_id);
      if (m.role === "assistant") {
        const call = contents.find((c) => c.type === "function_call");
        const cp = fields(call?.additional_properties);
        step =
          (op ? exchanges.get(key(source, op)) : undefined) ??
          (attempt ? exchanges.get(key(source, attempt)) : undefined) ??
          findCall(
            source,
            [
              str(cp._chrys_operation_id),
              str(call?.call_id),
              str(cp._chrys_analytics_item_id),
            ],
            round.id,
          )?.step;
        if (
          !step &&
          !call &&
          !op &&
          !attempt &&
          body &&
          !agent &&
          round !== orphan
        ) {
          (round.replies ??= []).push(ref(source, body, "assistant", ts));
          continue;
        }
        if (
          !step &&
          (call ||
            attempt ||
            op ||
            body ||
            contents.some((c) => c.type === "text_reasoning"))
        ) {
          step = stepFor(
            source,
            round,
            [op, attempt, id],
            str(call?.name) ?? (attempt || op ? "模型调用" : "回复"),
          );
        }
      }
      for (const c of contents) {
        const cp = fields(c.additional_properties);
        const ids = [
          str(cp._chrys_operation_id),
          str(c.call_id),
          str(cp._chrys_analytics_item_id),
        ];
        if (c.type === "function_result") {
          results.push({ ids, c, round });
          continue;
        }
        if (!step) continue;
        if (c.type === "function_call") {
          const { tool } = callFor(source, round, ids, str(c.name), step);
          details[tool.ref.row.at] = c.arguments;
          tool.hasArgs = c.arguments != null;
          tool.duration ??= num(fields(cp._chrys_timing).duration_ms);
          tool.runtimeIds = [
            ...new Set([
              ...(tool.runtimeIds ?? []),
              ...ids.filter((id): id is string => !!id),
            ]),
          ];
          tool.block.path = argumentPath(c.arguments);
          tool.ref.row.timestamp ??= ts;
        } else if (c.type === "text" || c.type === "text_reasoning") {
          const r = ref(source, c.text, "assistant", ts);
          r.row.messageId = attempt ?? op ?? id;
          r.row.blocks = [
            { index: 0, type: c.type === "text" ? "text" : "thinking" },
          ];
          step.rows.push(r);
          if (c.type === "text" && step.title === "模型调用" && str(c.text))
            step.title = String(c.text).slice(0, 80);
        }
      }
    }
    for (const { ids, c, round } of results) {
      const { tool, step } =
        findCall(source, ids, round.id) ??
        callFor(source, round, ids, undefined);
      const failed = c.exception != null && c.exception !== "";
      const props = fields(c.additional_properties);
      const meta = fields(props._chrys_tool_result_metadata);
      const stamp = outcome(fields(props._exec_stamp).outcome);
      if (!finished.has(tool)) {
        if (meta.interrupted === true || stamp === "cancelled")
          tool.status = "cancelled";
        else if (
          failed ||
          meta.failed === true ||
          meta.errored === true ||
          stamp === "failed"
        )
          tool.status = "failed";
        else if (
          stamp === "success" ||
          c.result != null ||
          list(c.items).length
        )
          tool.status = "success";
      }
      const childId = str(meta.sub_agent_invocation_id);
      if (childId) {
        const child = addAgent(childId);
        tool.agent = childId;
        child.round ||= step.round;
      }
      const block: Block = {
        type: "tool_result",
        index: 0,
        is_error: tool.status === "failed",
      };
      tool.result = {
        block,
        ref: ref(
          source,
          failed ? c.exception : (c.result ?? c.items),
          "tool_result",
        ),
      };
    }
  }
  addMessages(main, "main");
  for (const child of archive.children) {
    const root = fields(child),
      meta = fields(root.meta),
      id = str(meta.invocation_id);
    if (!id) continue;
    const a = addAgent(id);
    const ids = [
      str(meta.parent_event_call_id),
      str(meta.parent_provider_call_id),
    ].filter((v): v is string => !!v);
    const call = findCall("main", ids);
    if (call) {
      a.round ||= call.step.round;
      call.tool.agent = id;
    }
    a.status ??= outcome(meta.status);
    a.file.meta!.agentType ??=
      str(meta.agent_display_name) ?? str(meta.agent_profile);
    a.file.meta!.startTime ??= instant(meta.created_at);
    a.file.meta!.endTime ??= instant(meta.ended_at);
    addMessages(fields(root.state), a.file.name, a);
  }
  for (const [a, ids] of bindings) {
    const call = findCall("main", ids, a.round);
    if (call) call.tool.agent = a.id;
  }
  for (const a of model.agents)
    for (const s of a.steps) {
      s.round = a.round ?? "";
      if (!a.round) orphan.steps.push(s);
    }
  const mutations = new Map<Tool, Set<string>>();
  const ops = new Map([
    ["create", "创建"],
    ["modify", "修改"],
    ["delete", "删除"],
  ]);
  for (const v of list(fields(main.chrys_mutations).turns)) {
    const turn = fields(v),
      round = byNumber.get(Number(turn.turn_id)) ?? orphan;
    for (const entry of list(turn.mutations)) {
      const m = fields(entry),
        path = str(m.path),
        op = ops.get(String(m.operation));
      if (
        !path ||
        !op ||
        m.provenance !== "proven" ||
        (str(m.before_hash) && m.before_hash === m.after_hash)
      )
        continue;
      const ids = [str(m.tool_operation_id), str(m.tool_call_id)];
      let item = findCall("main", ids, round.id);
      if (!item) {
        item = callFor("main", round, ids, "文件变更");
        item.tool.status = "success";
      }
      const paths = mutations.get(item.tool) ?? new Set<string>();
      if (paths.has(path)) continue;
      paths.add(path);
      mutations.set(item.tool, paths);
      model.files.push({ ...item, path, op, confirmedChange: true });
    }
  }
  for (const s of model.steps)
    for (const t of s.tools) {
      const name = t.block.name,
        path = t.block.path;
      if (!path || !name || mutations.get(t)?.has(path)) continue;
      const op =
        name === "read_file"
          ? "读取"
          : name === "write_file"
            ? "写入"
            : name === "edit_file"
              ? "修改"
              : undefined;
      if (op)
        model.files.push({
          step: s,
          tool: t,
          path,
          op,
          confirmedChange: false,
        });
    }
  model.files.sort(
    (a, b) =>
      (instant(a.tool.ref.row.timestamp) ?? Infinity) -
      (instant(b.tool.ref.row.timestamp) ?? Infinity),
  );
  model.rounds.sort((a, b) => a.number! - b.number!);
  for (const r of model.rounds) r.totals = tokenTotals(r.steps);
  return { model, details };
}
