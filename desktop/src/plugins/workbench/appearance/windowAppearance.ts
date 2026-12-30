import { normalizeUiFontSizePx } from "../config.ts";
import type { WorkbenchAppearance } from "../types.ts";
import { applyWindowAppearance } from "./appearance.ts";

const channelName = "aaw-desktop.appearance";

export function publishWorkbenchAppearance(
  appearance: WorkbenchAppearance,
): () => void {
  if (typeof BroadcastChannel !== "function") return () => {};
  const channel = new BroadcastChannel(channelName);
  const publish = () => {
    const { theme, uiFontSize, glassEnabled } = appearance.getSnapshot();
    channel.postMessage({ theme, uiFontSize, glassEnabled });
  };
  channel.onmessage = ({ data }) => {
    if (data === "request") publish();
  };
  const unsubscribe = appearance.subscribe(publish);
  publish();
  return () => {
    unsubscribe();
    channel.close();
  };
}

export function bindSecondaryWindowAppearance(
  root: HTMLElement,
  saved?: { theme?: unknown; uiFontSize?: unknown; glassEnabled?: unknown } | null,
): () => void {
  applyWindowAppearance(root, {
    theme: saved?.theme === "warm" ? "warm" : "dark",
    glassEnabled: saved?.glassEnabled === true,
    uiFontSize: normalizeUiFontSizePx(saved?.uiFontSize),
  });
  if (typeof BroadcastChannel !== "function") return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (
      data !== null && typeof data === "object" &&
      "theme" in data && "uiFontSize" in data &&
      (data.theme === "warm" || data.theme === "dark") &&
      (!("glassEnabled" in data) || typeof data.glassEnabled === "boolean") &&
      typeof data.uiFontSize === "number"
    )
      applyWindowAppearance(root, {
        theme: data.theme,
        glassEnabled: "glassEnabled" in data && data.glassEnabled === true,
        uiFontSize: normalizeUiFontSizePx(data.uiFontSize),
      });
  };
  channel.postMessage("request");
  return () => channel.close();
}
