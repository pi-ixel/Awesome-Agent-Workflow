/**
 * 沙箱 iframe 消息路由：全窗口只挂一个 message 监听，按来源窗口分发给
 * 对应的讲解图；最后一个订阅撤销时移除监听。
 */
import {
  isVisualFrameMessage,
  type VisualFrameMessage,
} from "./frameDocument.ts";

type Handler = (message: VisualFrameMessage) => void;

const handlers = new Map<MessageEventSource, Handler>();

function route(event: MessageEvent): void {
  if (event.source === null) return;
  const handler = handlers.get(event.source);
  if (handler === undefined || !isVisualFrameMessage(event.data)) return;
  handler(event.data);
}

export function listenVisualFrame(
  source: Window,
  handler: Handler,
): () => void {
  if (handlers.size === 0) window.addEventListener("message", route);
  handlers.set(source, handler);
  return () => {
    if (handlers.get(source) !== handler) return;
    handlers.delete(source);
    if (handlers.size === 0) window.removeEventListener("message", route);
  };
}
