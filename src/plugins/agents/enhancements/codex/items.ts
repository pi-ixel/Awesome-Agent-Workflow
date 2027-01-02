import { asObj, asStr, type JsonObject } from "./json.ts";

const TOOL_ITEM_TYPES: ReadonlySet<string> = new Set([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "webSearch",
  "fileRead",
]);

const READ_ONLY_COMMAND_ACTIONS: ReadonlySet<string> = new Set([
  "read",
  "search",
  "listFiles",
]);

function mapToolKind(itemType: string, item: JsonObject): string {
  switch (itemType) {
    case "commandExecution": {
      const actions = Array.isArray(item.commandActions)
        ? item.commandActions
        : [];
      if (actions.length > 0) {
        const types = actions.map((a) => asStr(asObj(a).type) ?? "");
        if (types.every((t) => READ_ONLY_COMMAND_ACTIONS.has(t))) {
          return types.every((t) => t === "search") ? "search" : "read";
        }
      }
      return "execute";
    }
    case "fileChange":
      return "edit";
    case "webSearch":
      return "search";
    case "fileRead":
      return "read";
    default:
      // 外部 MCP 工具不受 Codex readOnly 沙箱约束，且工具名可能含写操作，默认按「其他」处理。
      return "other";
  }
}

/** 卡片上展示的工具输入与结果：MCP 工具只给调用参数和工具结果，整条记录会被原样当成摘要。 */
function toolInput(itemType: string, item: JsonObject): unknown {
  return itemType === "mcpToolCall" ? asObj(item.arguments) : item;
}

function toolOutput(itemType: string, item: JsonObject): unknown {
  if (itemType !== "mcpToolCall") return item;
  if (item.error != null)
    return (
      asStr(asObj(item.error).message) ??
      asStr(item.error) ??
      JSON.stringify(item.error)
    );
  const content = asObj(item.result).content;
  const texts = Array.isArray(content)
    ? content.flatMap((block) => {
        const text = asObj(block).text;
        return typeof text === "string" ? [text] : [];
      })
    : [];
  return texts.length > 0 ? texts.join("\n") : (item.result ?? null);
}

function completedContent(
  itemType: string,
  item: JsonObject,
): unknown[] | undefined {
  const parts: string[] = [];
  if (itemType === "commandExecution") {
    const output = asStr(item.aggregatedOutput) ?? asStr(item.output);
    if (output) parts.push(output);
    if (typeof item.exitCode === "number" && item.exitCode !== 0)
      parts.push(`exitCode: ${item.exitCode}`);
  } else if (itemType === "fileChange") {
    for (const c of Array.isArray(item.changes) ? item.changes : []) {
      const ch = asObj(c);
      const path = asStr(ch.path);
      const diff = asStr(ch.diff);
      if (path && diff) parts.push(`${path}\n${diff}`);
      else if (path) parts.push(path);
    }
  } else if (itemType === "mcpToolCall") {
    if (item.error !== undefined) {
      parts.push(
        typeof item.error === "string"
          ? item.error
          : JSON.stringify(item.error),
      );
    } else if (item.result !== undefined) {
      parts.push(
        typeof item.result === "string"
          ? item.result
          : JSON.stringify(item.result),
      );
    }
  }
  if (parts.length === 0) return undefined;
  return [
    { type: "content", content: { type: "text", text: parts.join("\n") } },
  ];
}

/**
 * codex 的工具条目 → ACP 工具卡片。`started` 新建卡片；`completed` 更新卡片；
 * `replayed` 是历史回放，一次给出完整卡片。不是工具条目时返回 undefined。
 */
export function toolCallUpdate(
  item: JsonObject,
  phase: "started" | "completed" | "replayed",
): JsonObject | undefined {
  const itemType = asStr(item.type) ?? "";
  if (!TOOL_ITEM_TYPES.has(itemType)) return undefined;
  const rawStatus = asStr(item.status);
  const status =
    phase === "started"
      ? "in_progress"
      : rawStatus === "failed" || rawStatus === "declined"
        ? "failed"
        : "completed";
  const content =
    phase === "started" ? undefined : completedContent(itemType, item);
  return {
    sessionUpdate: phase === "completed" ? "tool_call_update" : "tool_call",
    toolCallId: asStr(item.id) ?? "tool",
    title: asStr(item.tool) ?? asStr(item.command) ?? itemType,
    kind: mapToolKind(itemType, item),
    status,
    ...(phase !== "completed" ? { rawInput: toolInput(itemType, item) } : {}),
    ...(phase !== "started" ? { rawOutput: toolOutput(itemType, item) } : {}),
    ...(content ? { content } : {}),
  };
}

/** `thread/resume` 带回的历史 → 按顺序回放的 ACP 会话更新。 */
export function historyUpdates(thread: JsonObject): JsonObject[] {
  const updates: JsonObject[] = [];
  const text = (sessionUpdate: string, value: string) =>
    updates.push({ sessionUpdate, content: { type: "text", text: value } });
  for (const rawTurn of Array.isArray(thread.turns) ? thread.turns : []) {
    const turn = asObj(rawTurn);
    for (const rawItem of Array.isArray(turn.items) ? turn.items : []) {
      const item = asObj(rawItem);
      const itemType = asStr(item.type) ?? "";
      if (itemType === "userMessage") {
        for (const block of Array.isArray(item.content) ? item.content : []) {
          const value = asStr(asObj(block).text);
          if (value) text("user_message_chunk", value);
        }
      } else if (itemType === "agentMessage") {
        const value = asStr(item.text);
        if (value) text("agent_message_chunk", value);
      } else if (itemType === "reasoning") {
        const summary = Array.isArray(item.summary)
          ? item.summary
              .filter((s): s is string => typeof s === "string")
              .join("\n")
          : asStr(item.text);
        if (summary) text("agent_thought_chunk", summary);
      } else {
        const tool = toolCallUpdate(item, "replayed");
        if (tool) updates.push(tool);
      }
    }
  }
  return updates;
}

export function planEntries(plan: unknown) {
  return (Array.isArray(plan) ? plan : []).map((step) => {
    const s = asObj(step);
    const rawStatus = asStr(s.status) ?? "pending";
    return {
      content: asStr(s.step) ?? "",
      priority: "medium",
      status:
        rawStatus === "inProgress"
          ? "in_progress"
          : rawStatus === "completed"
            ? "completed"
            : "pending",
    };
  });
}

export function promptInput(promptBlocks: unknown): unknown[] {
  if (!Array.isArray(promptBlocks)) return [];
  const out: unknown[] = [];
  for (const block of promptBlocks) {
    const obj = asObj(block);
    if (obj.type === "text" && typeof obj.text === "string") {
      out.push({ type: "text", text: obj.text });
    } else if (obj.type === "image" && typeof obj.data === "string") {
      const mime = asStr(obj.mimeType) ?? "image/png";
      out.push({ type: "image", url: `data:${mime};base64,${obj.data}` });
    } else if (obj.type === "resource") {
      const resource = asObj(obj.resource);
      if (typeof resource.text === "string")
        out.push({ type: "text", text: resource.text });
    }
  }
  return out;
}

function nameValuePairs(pairs: unknown): Record<string, string> | undefined {
  if (!Array.isArray(pairs) || pairs.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const pair of pairs) {
    const obj = asObj(pair);
    const name = asStr(obj.name);
    if (!name || typeof obj.value !== "string") continue;
    out[name] = obj.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 将 ACP `mcpServers` 列表翻译为 codex app-server 线程级点路径 `config` 覆盖
 * （`mcp_servers.<name>`），仅追加本次会话的动态 MCP，保留用户全局 `~/.codex/config.toml`
 * 中已配置的其他 MCP 服务且零落盘修改。
 */
export function mcpConfigOverride(
  mcpServers: unknown,
): Record<string, JsonObject> | undefined {
  if (!Array.isArray(mcpServers) || mcpServers.length === 0) return undefined;
  const overrides: Record<string, JsonObject> = {};
  for (const entry of mcpServers) {
    const obj = asObj(entry);
    const name = asStr(obj.name);
    if (!name) continue;
    if (obj.type === "http" || obj.type === "sse") {
      const url = asStr(obj.url);
      if (!url) continue;
      const httpHeaders = nameValuePairs(obj.headers);
      overrides[`mcp_servers.${name}`] = {
        url,
        ...(httpHeaders ? { http_headers: httpHeaders } : {}),
      };
      continue;
    }
    const command = asStr(obj.command);
    if (!command) continue;
    const args = Array.isArray(obj.args)
      ? obj.args.filter((item): item is string => typeof item === "string")
      : [];
    const env = nameValuePairs(obj.env);
    overrides[`mcp_servers.${name}`] = {
      command,
      args,
      ...(env ? { env } : {}),
    };
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}
