import { sessionDomains } from "../../agentRuntime/service.ts";
import { verifyTranscript } from "./switchTranscript.ts";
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
  const store = candidate.store.getState();
  store.beginOpenSession(sessionId);
  let replay: typeof original = [];
  let isForeign = false;
  candidate.detachViews = channel.conversation.subscribe((event) => {
    if ("sessionId" in event && event.sessionId !== sessionId) {
      isForeign = true;
      return;
    }
    store.handleEvent(event);
    replay = candidate.store.getState().items;
    candidate.status.getState().handleSessionEvent(event);
  });
  await factory.load(candidate, sessionId);
  if (candidate.session.sessionId !== sessionId)
    throw new Error("原会话身份不一致");
  if (isForeign) throw new Error("回放包含其他会话的记录");
  if (current.store.getState().items !== original)
    throw new Error("核对期间原会话发生变化，请重试");
  verifyTranscript(original, replay);
  return () => {
    if (current.store.getState().items !== original || isForeign)
      throw new Error("提交前原会话发生变化，请重试");
    verifyTranscript(original, replay);
  };
}
