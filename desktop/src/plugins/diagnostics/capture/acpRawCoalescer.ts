import type { AcpRawDirection } from "../types.ts";

export interface AcpRawRecord {
  readonly line: string;
  readonly connectionId: string;
  readonly direction: AcpRawDirection;
  readonly at: number;
}

const STREAM_TEXT_UPDATES = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message_chunk",
]);

interface ParsedTextChunk {
  readonly key: string;
  readonly sessionId: string;
  readonly sessionUpdate: string;
  readonly text: string;
  readonly messageId?: string;
}

interface PendingChunkBuffer {
  readonly connectionId: string;
  readonly key: string;
  readonly sessionId: string;
  readonly sessionUpdate: string;
  readonly messageId?: string;
  readonly originalLine: string;
  readonly texts: string[];
  textBytes: number;
  rawBytes: number;
  count: number;
  readonly firstAt: number;
  lastAt: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 仅匹配纯文本流式 `session/update` 通知；带图片、非文本块或额外字段的帧原样保留。 */
function parseCoalesceableTextChunk(
  record: AcpRawRecord,
): ParsedTextChunk | null {
  if (record.direction !== "in") return null;
  if (!record.line.includes("session/update")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(record.line);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  if (parsed.method !== "session/update" || parsed.id !== undefined)
    return null;
  const params = parsed.params;
  if (!isPlainRecord(params)) return null;
  for (const key of Object.keys(params)) {
    if (key !== "sessionId" && key !== "update") return null;
  }
  if (typeof params.sessionId !== "string" || !params.sessionId) return null;
  const update = params.update;
  if (!isPlainRecord(update)) return null;
  const sessionUpdate = update.sessionUpdate;
  if (
    typeof sessionUpdate !== "string" ||
    !STREAM_TEXT_UPDATES.has(sessionUpdate)
  ) {
    return null;
  }
  for (const key of Object.keys(update)) {
    if (key !== "sessionUpdate" && key !== "content" && key !== "messageId") {
      return null;
    }
  }
  if (update.messageId !== undefined && typeof update.messageId !== "string") {
    return null;
  }
  const content = update.content;
  if (!isPlainRecord(content)) return null;
  const contentKeys = Object.keys(content);
  if (
    contentKeys.length !== 2 ||
    content.type !== "text" ||
    typeof content.text !== "string"
  ) {
    return null;
  }
  const messageId =
    typeof update.messageId === "string" ? update.messageId : undefined;
  return {
    key: `${record.connectionId}\0${params.sessionId}\0${sessionUpdate}\0${messageId ?? ""}`,
    sessionId: params.sessionId,
    sessionUpdate,
    text: content.text,
    messageId,
  };
}

/**
 * 合并同一连接上连续到达的纯文本流式 `session/update` 通知，避免逐 token 刷爆日志队列与磁盘。
 * 任何非同类报文（工具调用、图片、请求/响应等）到来前立即先刷出当前缓冲，严格保持时序。
 */
export function createAcpRawCoalescer({
  emit,
  maxWindowMs = 1000,
  idleMs = 400,
  maxBytes = 32 * 1024,
}: {
  readonly emit: (record: AcpRawRecord) => void;
  readonly maxWindowMs?: number;
  readonly idleMs?: number;
  readonly maxBytes?: number;
}) {
  const pendingByConnection = new Map<string, PendingChunkBuffer>();
  const encoder = new TextEncoder();

  function flushBuffer(connectionId: string): void {
    const buffer = pendingByConnection.get(connectionId);
    if (!buffer) return;
    pendingByConnection.delete(connectionId);
    if (buffer.count === 1) {
      emit({
        line: buffer.originalLine,
        connectionId: buffer.connectionId,
        direction: "in",
        at: buffer.firstAt,
      });
      return;
    }
    const line = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: buffer.sessionId,
        update: {
          sessionUpdate: buffer.sessionUpdate,
          content: { type: "text", text: buffer.texts.join("") },
          ...(buffer.messageId !== undefined
            ? { messageId: buffer.messageId }
            : {}),
        },
        _coalesced: {
          count: buffer.count,
          firstAt: buffer.firstAt,
          lastAt: buffer.lastAt,
          rawBytes: buffer.rawBytes,
        },
      },
    });
    emit({
      line,
      connectionId: buffer.connectionId,
      direction: "in",
      at: buffer.lastAt,
    });
  }

  return {
    push(record: AcpRawRecord): void {
      const chunk = parseCoalesceableTextChunk(record);
      if (!chunk) {
        flushBuffer(record.connectionId);
        emit(record);
        return;
      }
      const chunkTextBytes = encoder.encode(chunk.text).length;
      const chunkRawBytes = encoder.encode(record.line).length;
      const existing = pendingByConnection.get(record.connectionId);
      if (existing) {
        if (
          existing.key !== chunk.key ||
          existing.textBytes + chunkTextBytes > maxBytes ||
          record.at - existing.firstAt >= maxWindowMs
        ) {
          flushBuffer(record.connectionId);
        } else {
          existing.texts.push(chunk.text);
          existing.textBytes += chunkTextBytes;
          existing.rawBytes += chunkRawBytes;
          existing.count += 1;
          existing.lastAt = record.at;
          return;
        }
      }
      pendingByConnection.set(record.connectionId, {
        connectionId: record.connectionId,
        key: chunk.key,
        sessionId: chunk.sessionId,
        sessionUpdate: chunk.sessionUpdate,
        messageId: chunk.messageId,
        originalLine: record.line,
        texts: [chunk.text],
        textBytes: chunkTextBytes,
        rawBytes: chunkRawBytes,
        count: 1,
        firstAt: record.at,
        lastAt: record.at,
      });
    },
    flushDue(now: number): void {
      for (const [connectionId, buffer] of [...pendingByConnection.entries()]) {
        if (
          now - buffer.lastAt >= idleMs ||
          now - buffer.firstAt >= maxWindowMs
        ) {
          flushBuffer(connectionId);
        }
      }
    },
    flushAll(): void {
      for (const connectionId of [...pendingByConnection.keys()]) {
        flushBuffer(connectionId);
      }
    },
    hasPending: () => pendingByConnection.size > 0,
  };
}
