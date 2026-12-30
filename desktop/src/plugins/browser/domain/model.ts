export { browserObservationUrl } from "../../../shared/urlPrivacy.ts";

function decodeBrowserPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function browserAddressLabel(address: string): string {
  if (/^https?:\/\/.+/i.test(address))
    return address.replace(/^https?:\/\//i, "");
  if (!/^file:\/\/.+/i.test(address)) return address;
  const path = address.slice("file://".length);
  const queryIndex = path.search(/[?#]/);
  const filePath = decodeBrowserPath(
    queryIndex === -1 ? path : path.slice(0, queryIndex),
  );
  const displayPath = /^\/[a-z]:\//i.test(filePath)
    ? filePath.slice(1).replaceAll("/", "\\")
    : filePath.startsWith("/")
      ? filePath
      : `//${filePath}`;
  return displayPath + (queryIndex === -1 ? "" : path.slice(queryIndex));
}

export function browserTabLabel(
  title: string | null | undefined,
  address: string | null,
): string {
  const pageTitle = title?.trim();
  if (pageTitle && pageTitle !== address) return pageTitle;
  if (!address || address === "about:blank") return "新标签页";
  try {
    const url = new URL(address);
    if (url.protocol === "file:") {
      return (
        decodeBrowserPath(url.pathname.split("/").at(-1) || "") || "本地文件"
      );
    }
    return url.hostname || address;
  } catch {
    return address;
  }
}

export function normalizeBrowserNavigationTarget(
  input: string,
  allowLocalHtml = false,
): {
  url?: string;
  error?: "NAVIGATION_DENIED" | "INVALID_URL";
} {
  const value = input.trim();
  if (value === "about:blank") return { url: value };
  try {
    const url = new URL(value);
    if (allowLocalHtml && url.protocol === "file:") return { url: value };
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { error: "NAVIGATION_DENIED" };
    }
    return { url: value };
  } catch {
    return { error: "INVALID_URL" };
  }
}

/** 地址栏补全用户输入，链接、恢复和 MCP 继续使用完整地址。 */
export function normalizeBrowserAddressInput(
  input: string,
  allowLocalHtml: boolean,
): ReturnType<typeof normalizeBrowserNavigationTarget> {
  const value = input.trim();
  const host =
    /^(\[[0-9a-f:.]+\]|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.?)(?::\d+)?(?=[/?#]|$)/iu.exec(
      value,
    )?.[1];
  const hostname = host?.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    (hostname !== "localhost" &&
      !hostname.includes(".") &&
      !hostname.startsWith("["))
  ) {
    return normalizeBrowserNavigationTarget(value, allowLocalHtml);
  }
  try {
    const url = new URL(`http://${value}`);
    const isDevelopment =
      url.port ||
      hostname.startsWith("[") ||
      /^\d+(?:\.\d+){3}$/.test(url.hostname) ||
      /(?:^|\.)localhost$|\.local$/.test(hostname);
    if (!isDevelopment) url.protocol = "https:";
    return { url: url.href };
  } catch {
    return { error: "INVALID_URL" };
  }
}

export function changeBrowserPageZoom(
  pageZoom: number,
  direction: "in" | "out" | "reset",
): number {
  return direction === "reset"
    ? 1
    : Math.min(3, Math.max(0.25, pageZoom + (direction === "in" ? 0.1 : -0.1)));
}

export function calculateBrowserBounds(
  rect: { x: number; y: number; width: number; height: number },
  devicePixelRatio: number,
): { x: number; y: number; width: number; height: number } {
  if (
    !Number.isFinite(devicePixelRatio) ||
    devicePixelRatio <= 0 ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    throw new Error("INVALID_BOUNDS");
  }
  return {
    x: Math.round(rect.x * devicePixelRatio),
    y: Math.round(rect.y * devicePixelRatio),
    width: Math.round(rect.width * devicePixelRatio),
    height: Math.round(rect.height * devicePixelRatio),
  };
}

export function createBrowserRestorePlan(
  tabs: readonly { readonly id: string; readonly url: string | null }[],
  activeTabId: string | null,
): { urls: string[]; activeIndex: number | null } {
  const urls: string[] = [];
  let activeIndex: number | null = null;
  for (const tab of tabs) {
    const url = tab.url && normalizeBrowserNavigationTarget(tab.url).url;
    if (!url || url.length > 4096) continue;
    if (tab.id === activeTabId) activeIndex = urls.length;
    urls.push(url);
    if (urls.length === 32) break;
  }
  return { urls, activeIndex };
}
