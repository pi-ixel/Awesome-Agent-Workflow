import type { MessageUsage } from "../../../contracts/agent/session.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import {
  asRecord,
  asString,
  nonnegativeInteger,
} from "../../../shared/valueGuards.ts";
import { measureReply } from "./usageScope.ts";
import { isMainReply, sdkReplyModel } from "./sessionCatalog.ts";

type Data = Readonly<Record<string, unknown>>;

function counters(tokens: Data) {
  const cache = asRecord(tokens.cache);
  const input = tokens.input_tokens ?? tokens.input;
  const output = tokens.output_tokens ?? tokens.output;
  const read = tokens.cache_read_input_tokens ?? cache?.read;
  const write = tokens.cache_creation_input_tokens ?? cache?.write;
  return {
    ...(nonnegativeInteger(input) && { inputTokens: input }),
    ...(nonnegativeInteger(output) && { outputTokens: output }),
    ...(nonnegativeInteger(read) && { cachedReadTokens: read }),
    ...(nonnegativeInteger(write) && { cachedWriteTokens: write }),
  };
}

/** 分页重叠时正文、游标仍取新页，只从同一条旧记录补回欠缺的计量字段。 */
export function supplementUsage(newer: Data, older: Data): Data {
  const info = asRecord(newer.info);
  const prior = asRecord(older.info);
  const tokens = asRecord(info?.tokens);
  const fallback = asRecord(prior?.tokens);
  if (
    !info ||
    !fallback ||
    !prior ||
    !isMainReply(info) ||
    !isMainReply(prior) ||
    (info.parentID && prior.parentID && info.parentID !== prior.parentID) ||
    (info.modelID && prior.modelID && info.modelID !== prior.modelID) ||
    (info.providerID &&
      prior.providerID &&
      info.providerID !== prior.providerID) ||
    info.sessionID !== prior.sessionID ||
    info.id !== prior.id
  )
    return newer;
  return {
    ...newer,
    info: {
      ...info,
      ...(sdkReplyModel(prior) && !sdkReplyModel(info)
        ? { providerID: prior.providerID, modelID: prior.modelID }
        : {}),
      tokens: {
        ...fallback,
        ...tokens,
        ...(asRecord(fallback.cache) && {
          cache: { ...asRecord(fallback.cache), ...asRecord(tokens?.cache) },
        }),
      },
    },
  };
}

/** 回读期间的流式分项可能比最终消息页更完整。只保留计量所需的字段。 */
export function bufferUsage(
  entries: Map<string, Data>,
  sessionID: string,
  info: Data | null,
) {
  const id = asString(info?.id);
  const tokens = asRecord(info?.tokens);
  if (
    !id ||
    !tokens ||
    !info ||
    !isMainReply(info) ||
    (info.sessionID && info.sessionID !== sessionID)
  )
    return;
  const entry = {
    info: {
      id,
      sessionID,
      parentID: info.parentID,
      role: "assistant",
      tokens,
      modelID: info.modelID,
      providerID: info.providerID,
    },
  };
  const previous = entries.get(id);
  entries.set(id, previous ? supplementUsage(entry, previous) : entry);
}

interface Reply {
  userMessageId?: string;
  modelId?: string;
  usage?: MessageUsage;
  steps?: Map<string, MessageUsage>;
  isFinal?: boolean;
}

/** 每个会话单独实例化。步骤可先于消息到达，在用户消息归属明确后才发布。 */
export class MessageMeasurements {
  private readonly replies = new Map<string, Reply>();

  constructor(
    private readonly sessionId: string,
    private readonly emit: (event: SessionEvent) => void,
  ) {}

  private publish(reply: Reply, usage: MessageUsage) {
    if (!reply.userMessageId) return;
    this.emit({
      type: "message_usage",
      sessionId: this.sessionId,
      userMessageId: reply.userMessageId,
      usage: { ...usage, ...(reply.modelId && { modelId: reply.modelId }) },
    });
  }

  step(part: Data, messageId: string, stepId: string) {
    const tokens = asRecord(part.tokens);
    if (!tokens) return;
    const reply = this.replies.get(messageId) ?? {};
    if (reply.usage) return;
    const steps = (reply.steps ??= new Map<string, MessageUsage>());
    const usage: MessageUsage = {
      scope: "step",
      messageId,
      stepId,
      ...counters(tokens),
      ...steps.get(stepId),
    };
    steps.set(stepId, usage);
    this.replies.set(messageId, reply);
    this.publish(reply, usage);
  }

  info(
    info: Data,
    messageId: string,
    historyUser?: string,
    sources?: ReadonlySet<string>,
  ) {
    const time = asRecord(info.time);
    if (!isMainReply(info)) return;
    const reply = this.replies.get(messageId) ?? {};
    const parent = asString(info.parentID) || historyUser;
    if (parent && reply.userMessageId && parent !== reply.userMessageId) return;
    reply.userMessageId ??= parent;
    const actualModel = sdkReplyModel(info);
    if (actualModel && !reply.modelId?.includes("/"))
      reply.modelId = actualModel;
    reply.modelId ??= asString(info.modelID)?.trim() || undefined;
    this.replies.set(messageId, reply);
    const tokens = asRecord(info.tokens);
    const isFinal =
      !!info.finish || nonnegativeInteger(time?.completed) || !!info.error;
    const counts = tokens && counters(tokens);
    if (tokens && counts && Object.keys(counts).length) {
      const total = tokens.total ?? tokens.total_tokens;
      const usage: MessageUsage = {
        scope: "message",
        messageId,
        ...counts,
        ...(nonnegativeInteger(total) && { totalTokens: total }),
        ...(nonnegativeInteger(time?.created) && { startedAt: time.created }),
        ...(nonnegativeInteger(time?.completed) && { endedAt: time.completed }),
      };
      reply.usage = reply.isFinal
        ? { ...usage, ...reply.usage }
        : { ...reply.usage, ...usage };
      reply.steps = undefined;
    }
    if (isFinal && reply.usage) reply.isFinal = true;
    if (reply.usage) {
      this.publish(
        reply,
        measureReply(this.sessionId, reply.usage, { kind: "message" }),
      );
    } else if (!reply.steps && (reply.modelId || tokens) && isFinal)
      this.publish(reply, { messageId, scope: "message" });
    // 合并回放的步骤仍用原始消息 ID。若消息本身已有分项，绝不再叠加步骤。
    for (const id of sources ?? [messageId]) {
      const source = this.replies.get(id);
      if (
        !source ||
        source.usage ||
        reply.usage ||
        (source.userMessageId && source.userMessageId !== reply.userMessageId)
      )
        continue;
      source.userMessageId ??= reply.userMessageId;
      for (const step of source.steps?.values() ?? [])
        this.publish(source, step);
    }
  }

  remove(messageId: string) {
    this.replies.delete(messageId);
  }
}
