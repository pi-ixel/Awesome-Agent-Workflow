import type { SessionItem } from "../conversation/types.ts";

type Entry = {
  role: "user" | "assistant" | "tool";
  text: string;
  id?: string;
  data?: string;
};

function stable(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
}

// 只比较两个协议都能呈现的内容。分片、思考过程、时间和局部的 UI 编号不参与。
function transcript(items: readonly SessionItem[]) {
  const result: Entry[] = [];
  for (const item of items) {
    if (item.kind === "tool") {
      result.push({
        role: "tool",
        id: item.toolCallId,
        text: item.status ?? "",
        data: stable([
          item.rawInput,
          item.rawOutput ?? item.content ?? item.edit,
        ]),
      });
    } else if (item.kind === "user" || item.kind === "assistant") {
      const text = item.text.replace(/\r\n?/g, "\n");
      const refs = item.kind === "user" ? item.skillReferences : undefined;
      const data =
        item.attachments?.length || refs?.length
          ? stable([item.attachments ?? [], refs ?? []])
          : undefined;
      const prior = result.at(-1);
      if (
        item.kind === "assistant" &&
        !data &&
        prior?.role === "assistant" &&
        !prior.data
      ) {
        prior.text += text;
        if (prior.id !== item.messageId) prior.id = undefined;
      } else if (text || data || item.kind === "user") {
        result.push({ role: item.kind, text, id: item.messageId, data });
      }
    }
  }
  return result;
}

export function verifyTranscript(
  source: readonly SessionItem[],
  replay: readonly SessionItem[],
) {
  const expected = transcript(source);
  const actual = transcript(replay);
  if (!expected.length) return;
  if (!actual.length) throw new Error("原会话有消息，但目标端返回了空记录");
  if (actual.length !== expected.length)
    throw new Error("原会话与目标端的消息或工具记录数量不一致");
  for (let i = 0; i < expected.length; i++) {
    const a = expected[i]!,
      b = actual[i]!;
    if (
      a.role !== b.role ||
      a.text !== b.text ||
      a.data !== b.data ||
      (a.id && b.id && a.id !== b.id)
    )
      throw new Error(`原会话第 ${i + 1} 条消息、附件或工具结果与目标端不一致`);
  }
}
