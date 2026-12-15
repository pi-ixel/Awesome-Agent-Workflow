import {
  replyTail,
  sessionDomains,
  verifyReply,
} from "../../agentRuntime/service.ts";
import type { SessionRuntime } from "../conversation/SessionRuntime.ts";
import type { SessionFactory } from "../conversation/SessionFactory.ts";

/** 先把目标端真实回放投影到独立视图。缓存可以补齐图片、时间等元数据，
 * 但不能把空回放伪装成已成功恢复，也不能提前覆盖原连接的日志。 */
export async function restoreForSwitch(
  factory: SessionFactory,
  current: SessionRuntime,
  candidate: SessionRuntime,
  sessionId: string,
) {
  const channel = sessionDomains(candidate.session);
  if (!channel.session.canLoad) throw new Error("该版本未声明恢复会话能力");
  const original = current.store.getState().items;
  let expected = "";
  for (let i = original.length - 1; i >= 0; i--) {
    const item = original[i];
    if (item?.kind === "assistant" && !item.isStreaming) {
      expected = replyTail(item.text);
      if (expected) break;
    }
  }
  const store = candidate.store.getState();
  store.beginOpenSession(sessionId);
  let actual = "";
  let hasMessages = false;
  candidate.detachViews = channel.conversation.subscribe((event) => {
    if ("sessionId" in event && event.sessionId !== sessionId) return;
    if (
      event.type === "user_message_chunk" ||
      event.type === "agent_message_chunk"
    ) {
      hasMessages = true;
      if (expected && event.type === "agent_message_chunk")
        actual = replyTail(event.text, event.replace ? "" : actual);
    }
    store.handleEvent(event);
    candidate.status.getState().handleSessionEvent(event);
  });
  await factory.load(candidate, sessionId);
  if (candidate.session.sessionId !== sessionId)
    throw new Error("原会话身份不一致");
  if (
    !hasMessages &&
    (expected || original.some((item) => item.kind === "user"))
  )
    throw new Error("原会话有消息，但目标端返回了空记录");
  verifyReply(expected, actual);
}
