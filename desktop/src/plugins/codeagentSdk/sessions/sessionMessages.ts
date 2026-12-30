import { builtinToolKinds } from "../../../contracts/agent/tools.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import { asNumber, asRecord, asString } from "../../../shared/valueGuards.ts";
import {
  MessagePageError,
  partSource,
  readMessagePage,
  rows,
} from "./messagePage.ts";
import type { SdkTransport } from "./transport.ts";
import { MessageMeasurements, supplementUsage } from "./messageUsage.ts";

const sdkKinds = new Map(
  Array.from(builtinToolKinds, ([name, kind]) => [name.toLowerCase(), kind]),
);

type Data = Readonly<Record<string, unknown>>;
type Part =
  | {
      kind:
        "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk";
      text: string;
      /** 订阅接在流中间时，先显示增量。首次快照补齐 ID 后沿用已展示的键。 */
      deltaOnly?: boolean;
      displayId?: string;
    }
  | { kind: "tool"; id: string; snapshot: string };

export { rows };

export function updatedAt(info: Data) {
  const time = asRecord(info.time);
  const timestamp = asNumber(time?.updated) ?? asNumber(time?.created);
  if (timestamp !== null && Math.abs(timestamp) <= 8.64e15)
    return new Date(timestamp).toISOString();
}

/** 从末页向前读。只提交完整快照，分页失败时由调用方保留原来的历史。 */
export async function readHistory(
  transport: SdkTransport,
  directory: string,
  sessionID: string,
  isCurrent: () => boolean,
  previous?: { entries: Data[] },
) {
  const messages = new Map<string, Data>();
  const cursors = new Set<string>();
  let before: string | undefined;
  while (isCurrent()) {
    const page = await readMessagePage(transport, {
      directory,
      sessionID,
      limit: 100,
      ...(before && { before }),
    });
    if (before && page.data.every((entry) => messages.has(entry.info.id)))
      throw new MessagePageError("历史页重复，没有更早的消息");
    // 页内按时间正序。较新的页先入表，重叠消息保留新版本。
    for (let i = page.data.length - 1; i >= 0; i--) {
      const entry = page.data[i]!;
      const newer = messages.get(entry.info.id);
      messages.set(
        entry.info.id,
        newer ? supplementUsage(newer, entry) : entry,
      );
    }
    if (page.previous === null)
      return { entries: Array.from(messages.values()).reverse() };
    if (cursors.has(page.previous)) throw new MessagePageError("消息游标重复");
    // 仅在本轮收到的变更只涉及末条消息时复用已核实的前缀。
    if (previous && !before) {
      const index = previous.entries.findIndex(
        (entry) => asRecord(entry.info)?.id === page.previous,
      );
      if (index > 0)
        return {
          entries: [
            ...previous.entries.slice(0, index),
            ...Array.from(messages.values()).reverse(),
          ],
        };
    }
    before = page.previous;
    cursors.add(before);
  }
  throw new MessagePageError("会话已切换");
}

// 1.2616.01 的 SSE 增量用 block_N，快照和历史用 prt_N。只在同源消息、同类型内匹配。
function snapshotId(id: string) {
  const index = /^block_(\d+)$/.exec(id)?.[1];
  return index === undefined ? undefined : "prt_" + index;
}
function thoughtField(field: unknown) {
  return field === "thinking" || field === "reasoning";
}

/** 核对读取期间到达的文字。完整片段可以覆盖旧值，增量必须在本次新增文本中出现。 */
export function coversStream(
  before: Data[],
  after: Data[],
  changes: { type: string; props: Data }[],
) {
  const changed = new Map<
    string,
    { message: string; part: string; full?: string; delta: string }
  >();
  // 一次回读中，同一块可能积压数千个增量。每个块只查一次归属。
  const aliases = new Map<string, string>();
  const findEntry = (entries: Data[], id: string, partId?: string) => {
    const matches = (entry: Data) => {
      const owner = asRecord(entry.info)?.id;
      if (!partId && owner === id) return true;
      return rows(entry.parts).some(
        (part) =>
          (part.messageID ?? owner) === id && (!partId || part.id === partId),
      );
    };
    const last = entries.at(-1);
    return last && matches(last) ? last : entries.find(matches);
  };
  for (const { type, props } of changes) {
    if (type === "message.updated" || type === "message.created") {
      const info = asRecord(props.info);
      if (!info || typeof info.id !== "string") return false;
      const saved = asRecord(findEntry(after, info.id)?.info);
      if (
        !saved ||
        (info.sessionID && info.sessionID !== saved.sessionID) ||
        (info.role && info.role !== saved.role) ||
        (info.error && !saved.error) ||
        (info.finish && !saved.finish) ||
        (asRecord(info.time)?.completed && !asRecord(saved.time)?.completed)
      )
        return false;
      continue;
    }
    const part = asRecord(props.part);
    const message = asString(
      part?.messageID ?? props.messageID ?? props.assistantMessageID,
    );
    let id = asString(part?.id ?? props.partID ?? props.reasoningID);
    if (!message || !id) return false;
    if (type === "message.part.delta") {
      const alias = snapshotId(id);
      if (alias) {
        const kind = thoughtField(props.field) ? "reasoning" : "text";
        const key = JSON.stringify([message, id, kind]);
        const cached = aliases.get(key);
        if (cached) id = cached;
        else {
          const entry = findEntry(after, message, alias);
          if (
            entry &&
            rows(entry.parts).some(
              (candidate) =>
                (candidate.messageID ?? asRecord(entry.info)?.id) === message &&
                candidate.id === alias &&
                candidate.type === kind,
            ) &&
            !findEntry(after, message, id)
          )
            id = alias;
          aliases.set(key, id);
        }
      }
    }
    const key = JSON.stringify([message, id]);
    const value = asString(part?.text ?? props.delta ?? props.text);
    if (value === null) return false;
    if (type.endsWith(".delta")) {
      const item = changed.get(key) ?? { message, part: id, delta: "" };
      item.delta += value;
      changed.set(key, item);
    } else if (
      type === "message.part.updated" ||
      type === "session.next.reasoning.ended"
    ) {
      changed.set(key, { message, part: id, full: value, delta: "" });
    } else return false;
  }
  const text = (entries: Data[], message: string, id: string) => {
    const entry = findEntry(entries, message, id);
    return (
      entry &&
      asString(
        rows(entry.parts).find(
          (part) =>
            part.id === id &&
            (part.messageID ?? asRecord(entry.info)?.id) === message,
        )?.text,
      )
    );
  };
  for (const { message, part, full, delta } of changed.values()) {
    const current = text(after, message, part);
    if (current == null) return false;
    if (full !== undefined) {
      if (!current.startsWith(full + delta)) return false;
    } else {
      const prior = text(before, message, part) ?? "";
      if (
        !current.startsWith(prior) ||
        !current.slice(prior.length).endsWith(delta)
      )
        return false;
    }
  }
  return true;
}

/** 消息与片段在同一会话内有稳定 ID。增量和完整快照共用一份投影状态。 */
export class SessionMessages {
  private readonly usage: MessageMeasurements;
  private readonly users = new Set<string>();
  private readonly parts = new Map<string, Map<string, Part>>();
  private readonly tasks = new Map<
    string,
    { name: string; task: string; toolCallId: string }
  >();

  constructor(
    private readonly sessionId: string,
    private readonly emit: (event: SessionEvent) => void,
  ) {
    this.usage = new MessageMeasurements(sessionId, emit);
  }

  rememberUser(messageId: string) {
    this.users.add(messageId);
  }

  history(
    entries: Data[],
    mode: "append" | "tail" | "replay" | "revert" = "append",
    buffered?: ReadonlyMap<string, Data>,
  ) {
    if (mode === "replay" || mode === "revert") {
      // 主动回退可能清空会话，断线重连时的意外空页不能删除原投影。
      if (mode === "replay" && !entries.length && this.parts.size)
        throw new MessagePageError("已有历史，但 SDK 返回了空记录");
      const sources = new Set<unknown>();
      for (const item of entries) {
        sources.add(asRecord(item.info)?.id);
        for (const part of rows(item.parts)) sources.add(part.messageID);
      }
      for (const messageID of this.parts.keys())
        if (!sources.has(messageID))
          this.handle("message.removed", { messageID });
    }
    // 以原始消息和片段的组合定位增量，不能用分页游标覆盖原始消息 ID。
    const present = new Map<string, Set<string>>();
    const remember = (source: string) => {
      let ids = present.get(source);
      if (!ids) {
        ids = new Set();
        present.set(source, ids);
      }
      return ids;
    };
    let historyUser: string | undefined;
    for (const entry of entries) {
      const info = asRecord(entry.info);
      if (!info || info.sessionID !== this.sessionId) continue;
      const messageId = asString(info.id);
      if (!messageId) continue;
      if (info.role === "user") {
        this.rememberUser(messageId);
        historyUser = messageId;
      }
      remember(messageId);
      let replyId = messageId;
      const sources = new Set([messageId]);
      for (const part of rows(entry.parts)) {
        const source = partSource(part, messageId, this.sessionId);
        if (!source || (mode === "append" && source !== messageId)) continue;
        sources.add(source);
        if (info.role === "user") this.rememberUser(source);
        if (part.type === "text" && !part.ignored && !part.synthetic)
          replyId = source;
        this.update({ ...part, messageID: source });
        if (typeof part.id === "string") remember(source).add(part.id);
      }
      const extra = buffered?.get(messageId);
      const snapshot = extra
        ? (asRecord(supplementUsage(entry, extra).info) ?? info)
        : info;
      this.info(snapshot, replyId, historyUser, sources);
      // 合并行可能只保留最后一条的用量。其余来源必须已经通过本页片段归属校验。
      if (buffered?.size && info.role === "assistant") {
        for (const source of sources) {
          if (source === messageId) continue;
          const prior = asRecord(buffered.get(source)?.info);
          if (
            prior &&
            (!info.parentID ||
              !prior.parentID ||
              prior.parentID === info.parentID)
          )
            this.usage.info(prior, source, historyUser);
        }
      }
    }
    for (const [messageID, ids] of present) {
      for (const id of this.parts.get(messageID)?.keys() ?? [])
        if (!ids.has(id)) this.remove(messageID, id);
    }
  }

  private info(
    info: Data,
    replyId?: string,
    historyUser?: string,
    sources?: ReadonlySet<string>,
  ) {
    if (info.sessionID && info.sessionID !== this.sessionId) return;
    const messageId = asString(info.id);
    if (!messageId) return;
    if (info.role === "user") this.rememberUser(messageId);
    this.usage.info(info, replyId ?? messageId, historyUser, sources);
    if (
      info.role === "assistant" &&
      (asNumber(asRecord(info.time)?.completed) !== null || info.finish)
    ) {
      this.emit({
        type: "cursor_update",
        sessionId: this.sessionId,
        cursorId: messageId,
        messageId: replyId ?? messageId,
        canFork: !info.error,
      });
    }
  }

  handle(type: string, props: Data) {
    const messageId = asString(props.messageID);
    const partId = asString(props.partID);
    switch (type) {
      case "message.updated":
      case "message.created":
        this.info(asRecord(props.info) ?? {});
        break;
      case "message.removed":
        if (messageId) {
          for (const id of this.parts.get(messageId)?.keys() ?? [])
            this.remove(messageId, id);
          this.parts.delete(messageId);
          this.users.delete(messageId);
          this.usage.remove(messageId);
        }
        break;
      case "message.part.removed":
        if (messageId && partId) this.remove(messageId, partId);
        break;
      case "message.part.updated":
        this.update(asRecord(props.part) ?? {});
        break;
      case "message.part.delta":
        if (
          messageId &&
          partId &&
          (props.field === "text" || thoughtField(props.field))
        ) {
          this.text(
            messageId,
            partId,
            asString(props.delta) ?? "",
            thoughtField(props.field),
            true,
          );
        }
        break;
      case "session.next.reasoning.started":
      case "session.next.reasoning.delta":
      case "session.next.reasoning.ended": {
        const assistant = asString(props.assistantMessageID);
        const reasoning = asString(props.reasoningID);
        if (assistant && reasoning)
          this.text(
            assistant,
            reasoning,
            asString(props.text) ?? asString(props.delta) ?? "",
            true,
            !type.endsWith(".ended"),
          );
        break;
      }
      case "task.started":
      case "task.progress":
      case "task.notification":
        this.task(type, props);
        break;
      case "todo.updated":
        if (Array.isArray(props.todos))
          this.emit({
            type: "plan",
            sessionId: this.sessionId,
            entries: rows(props.todos).flatMap((todo) =>
              typeof todo.content !== "string"
                ? []
                : [
                    {
                      content: todo.content,
                      priority:
                        todo.priority === "high" || todo.priority === "low"
                          ? todo.priority
                          : "medium",
                      status:
                        todo.status === "completed" ||
                        todo.status === "in_progress"
                          ? todo.status
                          : "pending",
                    },
                  ],
            ),
          });
        break;
    }
  }

  private task(type: string, props: Data) {
    const participantId = asString(props.task_id);
    if (!participantId) return;
    const task = this.tasks.get(participantId) ?? {
      name: asString(props.agent_type) ?? "子任务",
      task: asString(props.description) ?? "",
      toolCallId: asString(props.tool_use_id) ?? participantId,
    };
    this.tasks.set(participantId, task);
    const ended = type === "task.notification";
    this.emit({
      type: type === "task.started" ? "tool_call" : "tool_call_update",
      sessionId: this.sessionId,
      toolCallId: task.toolCallId,
      title: task.task || task.name,
      status: ended
        ? props.status === "completed"
          ? "completed"
          : "failed"
        : "in_progress",
      subagent: {
        name: task.name,
        task: task.task,
        stats: null,
        detail:
          asString(props.summary) ?? asString(props.description) ?? undefined,
      },
    });
    if (ended) this.tasks.delete(participantId);
  }

  private message(messageId: string) {
    let parts = this.parts.get(messageId);
    if (!parts) {
      parts = new Map();
      this.parts.set(messageId, parts);
    }
    return parts;
  }

  private remove(messageId: string, partId: string) {
    const parts = this.parts.get(messageId);
    const part = parts?.get(partId);
    if (!part) return;
    parts?.delete(partId);
    if (part.kind === "tool") {
      this.emit({
        type: "tool_call_update",
        sessionId: this.sessionId,
        toolCallId: part.id,
        removed: true,
      });
    } else {
      this.emit({
        type: part.kind,
        sessionId: this.sessionId,
        messageId,
        partId: part.displayId ?? partId,
        text: "",
        removed: true,
      });
    }
  }

  private text(
    messageId: string,
    partId: string,
    value: string,
    isReasoning: boolean,
    isDelta = false,
    content?: unknown,
  ) {
    const parts = this.message(messageId);
    let previous = parts.get(partId);
    const type = this.users.has(messageId)
      ? "user_message_chunk"
      : isReasoning || (isDelta && previous?.kind === "agent_thought_chunk")
        ? "agent_thought_chunk"
        : "agent_message_chunk";
    // 真实同名 ID 优先。既不按正文去重，也不把两个已有快照合为一个。
    if (!previous && type !== "user_message_chunk" && !content) {
      if (isDelta) {
        const alias = snapshotId(partId);
        if (alias && parts.get(alias)?.kind === type) {
          partId = alias;
          previous = parts.get(alias);
        }
      } else if (/^prt_\d+$/.test(partId)) {
        const block = "block_" + partId.slice(4);
        const streamed = parts.get(block);
        if (streamed?.kind === type && streamed.deltaOnly) {
          parts.delete(block);
          previous = { ...streamed, displayId: block };
        }
      }
    }
    if (previous && previous.kind !== type) this.remove(messageId, partId);
    const before = previous?.kind === type ? previous.text : "";
    const after = isDelta ? before + value : value;
    const displayId = previous?.kind === type ? previous.displayId : undefined;
    parts.set(partId, {
      kind: type,
      text: after,
      displayId,
      deltaOnly:
        isDelta && (!previous || previous.kind !== type || previous.deltaOnly),
    });
    if (after === before && !content) return;
    const replace = !isDelta && !after.startsWith(before);
    this.emit({
      type,
      sessionId: this.sessionId,
      messageId,
      partId: displayId ?? partId,
      text: replace ? after : isDelta ? value : after.slice(before.length),
      ...(replace && { replace }),
      ...(content ? { content } : {}),
    });
  }

  private update(part: Data) {
    if (part.sessionID && part.sessionID !== this.sessionId) return;
    const messageId = asString(part.messageID);
    const partId = asString(part.id);
    if (!messageId || !partId) return;
    if (part.ignored || part.synthetic) return this.remove(messageId, partId);
    switch (part.type) {
      case "step-finish":
        this.usage.step(part, messageId, partId);
        break;
      case "text":
      case "reasoning":
        this.text(
          messageId,
          partId,
          asString(part.text) ?? "",
          part.type === "reasoning",
        );
        break;
      case "file": {
        const mime = asString(part.mime);
        const url = asString(part.url);
        if (!mime || !url || this.parts.get(messageId)?.has(partId)) return;
        const prefix = "data:" + mime + ";base64,";
        if (mime.startsWith("image/") && url.startsWith(prefix))
          this.text(messageId, partId, "", false, false, {
            type: "image",
            mimeType: mime,
            data: url.slice(prefix.length),
          });
        else
          this.text(
            messageId,
            partId,
            asString(part.filename) ?? "附件",
            false,
          );
        break;
      }
      case "tool": {
        const state = asRecord(part.state);
        const id = asString(part.callID);
        if (!state || !id) return;
        const parts = this.message(messageId);
        const prev = parts.get(partId);
        const snapshot = JSON.stringify(state);
        if (
          prev?.kind === "tool" &&
          prev.snapshot === snapshot &&
          prev.id === id
        )
          return;
        parts.set(partId, { kind: "tool", id, snapshot });
        const toolName = asString(part.tool) ?? "工具";
        const kind = sdkKinds.get(toolName.toLowerCase());
        this.emit({
          ...(kind ? { kind } : {}),
          type: prev ? "tool_call_update" : "tool_call",
          sessionId: this.sessionId,
          toolCallId: id,
          title: asString(state.title) ?? toolName,
          toolName,
          rawInput: state.input,
          rawOutput: state.output ?? state.error,
          status:
            state.status === "error"
              ? "failed"
              : state.status === "running"
                ? "in_progress"
                : state.status === "completed"
                  ? "completed"
                  : "pending",
        });
        break;
      }
    }
  }
}
