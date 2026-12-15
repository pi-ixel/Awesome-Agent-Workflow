import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { SdkTransport } from "./transport.ts";

type Data = Readonly<Record<string, unknown>>;
type Message = { info: Data & { id: string }; parts: Data[] };

export class MessagePageError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super("历史未完整加载，" + reason + "，请重试。", options);
  }
}

function isCursor(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length > 0);
}

function checkMessage(
  value: unknown,
  sessionID: string,
): asserts value is Message {
  const entry = asRecord(value);
  const info = asRecord(entry?.info);
  if (!info || !asString(info.id) || !Array.isArray(entry?.parts))
    throw new MessagePageError("消息格式无效");
  if (info.sessionID !== sessionID)
    throw new MessagePageError("消息不属于当前会话");
  if (info.role !== "user" && info.role !== "assistant")
    throw new MessagePageError("消息格式无效，缺少可识别的角色");
  for (const raw of entry.parts as unknown[]) {
    const part = asRecord(raw);
    if (!part || !asString(part.id) || !asString(part.type))
      throw new MessagePageError("消息格式无效");
    if (
      (part.sessionID !== undefined && part.sessionID !== sessionID) ||
      (part.messageID !== undefined && part.messageID !== info.id)
    )
      throw new MessagePageError("消息片段与当前会话或消息不匹配");
  }
}

/** 仅消息接口返回带游标的对象。整页校验通过后才能用于切换和历史回放。 */
export async function readMessagePage(
  transport: SdkTransport,
  params: {
    directory: string;
    sessionID: string;
    limit: number;
    before?: string;
  },
) {
  let page;
  try {
    page = asRecord(await transport.request("session.messages", params));
  } catch (error) {
    if (!params.before) throw error;
    throw new MessagePageError("读取更早的消息失败", { cause: error });
  }
  const cursor = asRecord(page?.cursor);
  const previous = cursor?.previous;
  const next = cursor?.next;
  if (!Array.isArray(page?.data) || !isCursor(previous) || !isCursor(next))
    throw new MessagePageError("CodeAgent 消息接口格式不兼容");
  const data = (page.data as unknown[]).map((entry) => {
    checkMessage(entry, params.sessionID);
    return entry;
  });
  // 无效的 before 也会得到 200 空页。此时上一页已明确声明还有历史。
  if (params.before && !data.length)
    throw new MessagePageError("历史游标已失效");
  if (
    (previous !== null && previous !== data[0]?.info.id) ||
    (next !== null && (!params.before || next !== data.at(-1)?.info.id))
  )
    throw new MessagePageError("消息游标与页边界不一致");
  return { data, previous };
}
