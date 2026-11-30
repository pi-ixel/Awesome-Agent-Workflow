import type { OfficeEditor, OfficeEditorOptions } from "./editor.ts";

import type { OfficeSnapshot } from "../../../contracts/office/types.ts";
type FrameMessage =
  | { type: "detached" }
  | { type: "ready" | "state"; state: OfficeSnapshot }
  | { type: "selection"; selection: Selection | null }
  | { type: "reply"; id: number; value?: boolean }
  | { type: "error"; id?: number; message: string };
interface Selection {
  page: string;
  id: string;
  markup: string;
  version: number;
  description: string;
}

export async function openEditor(
  options: OfficeEditorOptions,
): Promise<OfficeEditor> {
  const frame = document.createElement("iframe");
  frame.title = "PPTist 幻灯片编辑器";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.className = "office-slides-frame";

  options.signal?.throwIfAborted();
  let state = options.snapshot,
    selection: Selection | null = null,
    serial = 0;
  const channel = new MessageChannel();
  const waiting = new Map<
    number,
    { resolve: (result: boolean) => void; reject: (error: Error) => void }
  >();
  let resolveReady!: () => void, rejectReady!: (reason: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  let notifyDetached!: () => void;
  const detached = new Promise<void>((resolve) => {
    notifyDetached = resolve;
  });
  function command(action: string, params: Record<string, unknown> = {}) {
    const id = ++serial;
    return new Promise<boolean>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      channel.port1.postMessage({ action, id, ...params });
    });
  }
  function connect(event: MessageEvent) {
    if (
      event.source !== frame.contentWindow ||
      event.data !== "aaw-office-frame-ready"
    )
      return;
    window.removeEventListener("message", connect);
    frame.contentWindow!.postMessage("aaw-office-connect", "*", [
      channel.port2,
    ]);
    channel.port1.postMessage({
      type: "init",
      state,
      readOnly: options.isReadOnly,
    });
  }
  function dispose() {
    options.signal?.removeEventListener("abort", abort);
    window.removeEventListener("message", connect);
    for (const pending of waiting.values())
      pending.reject(Error("编辑器已关闭"));
    waiting.clear();
    channel.port1.close();
    frame.remove();
  }
  function abort() {
    rejectReady(Error("文稿已关闭"));
    dispose();
  }
  channel.port1.onmessage = ({ data }: MessageEvent<FrameMessage>) => {
    switch (data.type) {
      case "detached":
        notifyDetached();
        break;
      case "ready":
        state = data.state;
        resolveReady();
        break;
      case "state":
        if (!options.isReadOnly) {
          state = data.state;
          options.onChange();
        }
        break;
      case "selection":
        selection = data.selection;
        break;
      case "reply":
        waiting.get(data.id)?.resolve(data.value ?? true);
        waiting.delete(data.id);
        break;
      case "error": {
        const error = Error(data.message);
        if (!data.id) rejectReady(error);
        else {
          waiting.get(data.id)?.reject(error);
          waiting.delete(data.id);
        }
        break;
      }
    }
  };
  window.addEventListener("message", connect);
  options.signal?.addEventListener("abort", abort, { once: true });
  frame.src = "/office-pptist/editor.html";
  options.container.append(frame);
  const timer = setTimeout(
    () => rejectReady(Error("PPTist 初始化超时")),
    60000,
  );
  try {
    await ready;
  } catch (error) {
    dispose();
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
  return {
    snapshot: () => state,
    quote: () => selection?.description ?? "",
    target() {
      const target = selection;
      if (!target || options.isReadOnly) return;
      return {
        description: target.description,
        async apply(value) {
          await command("apply", { target, value });
        },
      };
    },
    undo: () => command("undo"),
    async flush() {
      if (frame.isConnected) await Promise.race([command("flush"), detached]);
      else {
        // 卸载时子文档会发出最后的草稿和 pagehide 消息；异常销毁的 WebView 也应能再次打开。
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            detached,
            new Promise<void>((resolve) => {
              timeout = setTimeout(resolve, 250);
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      }
    },
    setDarkMode() {},
    dispose,
  };
}
