import { createElement } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { useStore } from "zustand";
import { useSupervisor } from "./supervisorHooks.ts";

/** 会话页上的「断开并重连」；对话还没显示出来时，当前会话是别的，不放。 */
export function Reconnect() {
  const { conversationView, chat, view } = useSupervisor();
  const Button = useRegisteredSnapshot(
    conversationView,
    (state) => state?.Reconnect,
  );
  const threadId = useStore(view, (state) => state.threadId);
  const isShown = useStore(
    chat.store,
    ({ shown }) => shown?.threadId === threadId,
  );
  // 按钮由项目插件注入，引用稳定。
  return Button && isShown ? createElement(Button) : null;
}
