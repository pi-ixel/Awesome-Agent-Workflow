import type {
  BrowserDialog,
  BrowserSpace,
} from "../../src/contracts/browser/types.ts";
import { BrowserPanel } from "../../src/plugins/browser/ui/BrowserPanel.tsx";
import { createBrowserHost } from "../../src/plugins/host/browser/tauri.ts";
import type { BrowserRestoreSnapshot } from "../../src/plugins/host/browser/types.ts";

const sessionId = "appearance-demo";
const space: BrowserSpace = {
  browserId: "appearance",
  windowId: "main",
  workspaceId: "appearance",
  sessionId,
  generation: 1,
  agentActive: false,
  manualTakeover: true,
  tabs: [
    {
      tabId: "preview",
      sessionId,
      generation: 1,
      lifecycle: "ready",
      committedUrl: "https://example.test/notes",
      control: { controller: "user", generation: 1, ownerSessionId: sessionId },
    },
  ],
};
if (new URLSearchParams(location.search).has("browser-chrome")) {
  const tab = space.tabs[0]!;
  space.tabs = [
    { ...tab, committedUrl: "file:///D:/program/ZCode/demo-aquarium.html" },
    {
      ...tab,
      tabId: "web",
      committedUrl: "https://example.test/aquarium",
      title: "海底水族馆",
      favicon:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAA8SURBVDhPY1BKP/qfEsyALkAqHs4GYAPoanAagA+gq6W+AYQAunoMAwgZgq6WNgbgMgRdDV4DiMXDwAAAftiakfQHAc8AAAAASUVORK5CYII=",
    },
    {
      ...tab,
      tabId: "no-title",
      committedUrl: "https://docs.example.test/ref",
    },
  ];
}
const prompt: BrowserDialog = {
  dialogId: "draft",
  sessionId,
  tabId: "preview",
  origin: "https://example.test",
  dialogType: "prompt",
  message: "输入这条便签的标题",
  defaultValue: null,
  generation: 1,
  status: "pending",
  deadline: Date.now() + 60_000,
};
const replies: Record<string, unknown> = {
  browser_create_space: space,
  browser_snapshot: space,
  browser_approval_snapshot: [],
  browser_download_snapshot: [],
  browser_permission_snapshot: [],
  browser_dialog_snapshot: new URLSearchParams(location.search).has(
    "browser-prompt",
  )
    ? [prompt]
    : [],
  browser_data_catalog: [],
  browser_cleanup_preview: { sessionId, affected: [] },
};
let restore: BrowserRestoreSnapshot = { epoch: "", revision: null, urls: [] };
const host = createBrowserHost(<T,>(command: string, args?: unknown) => {
  if (command === "browser_restore_save") {
    const { update } = args as {
      update: BrowserRestoreSnapshot & { enabled: boolean };
    };
    restore = { ...update, revision: update.enabled ? "fixture" : null };
  }
  if (command === "browser_restore_read" || command === "browser_restore_save")
    return Promise.resolve(restore as T);
  return Promise.resolve(replies[command] as T);
});

export function BrowserAppearanceFixture({ visible = true } = {}) {
  return (
    <div className="h-[32rem] min-w-0">
      <BrowserPanel host={host} sessionId={sessionId} visible={visible} />
    </div>
  );
}
