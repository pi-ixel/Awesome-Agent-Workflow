/** Supervisor 验收页用的应用外框：真的顶栏、右侧边栏和文件面板，文件内容是编的。 */
import { desktopPanelLayouts } from "../../src/bootstrap/panelLayouts.ts";
import { desktopSettingsKey } from "../../src/plugins/configuration/config.ts";
import { createConfigurationScope } from "../../src/plugins/configuration/storage/records.ts";
import { createDocuments } from "../../src/plugins/documents/files/documents.ts";
import {
  documentPanels,
  registerDocumentPaths,
} from "../../src/plugins/documents/ui/workbench.tsx";
import { createHostExitGate } from "../../src/plugins/host/lifecycle/exitGate.ts";
import { webviewStorage } from "../../src/plugins/host/storage/storage.ts";
import { windowHost } from "../../src/plugins/host/window/window.ts";
import { createWorkbenchAppearance } from "../../src/plugins/workbench/appearance/appearance.ts";
import { DesktopWorkbench } from "../../src/plugins/workbench/composition/workbench.ts";
import {
  FileDiffIcon,
  GlobeIcon,
  SquareTerminalIcon,
} from "../../src/shared/ui/icons.tsx";

const listed: Readonly<Record<string, readonly string[]>> = {
  商城: ["docs/promo.md", "src/cart.ts", "src/checkout.ts", "package.json"],
  订单服务: ["src/order.py", "src/refund.py", "README.md"],
  docs: ["公告/十二月更新.md", "公告/会员日满减.md"],
};
const filesOf = (path: string) =>
  listed[path.split(/[\\/]/).filter(Boolean).at(-1) ?? ""] ?? [];

export function createSupervisorFrame(content: (path: string) => string) {
  const watchers = new Set<() => void>();
  const documents = createDocuments({
    preview: (path) => {
      const text = content(path);
      return Promise.resolve({
        kind: "text",
        content: text,
        bytes: text.length,
        mime: path.endsWith(".md") ? "text/markdown" : "text/plain",
      });
    },
    assetUrl: () => undefined,
    stat: (path) =>
      Promise.resolve({
        name: path.split(/[\\/]/).at(-1)!,
        path,
        directory: !/\.\w+$/.test(path),
      } as never),
    directory: (path) =>
      Promise.resolve({
        path,
        entries: filesOf(path).map((name) => ({
          name,
          path: `${path}/${name}`,
          directory: false,
        })),
        truncated: false,
      } as never),
    listWorkspaceFiles: (path) => Promise.resolve([...filesOf(path)]),
    openInFileManager: () => Promise.resolve(),
    saveMarkdown: () => Promise.resolve(),
    watch: (_paths, changed) => {
      watchers.add(changed);
      return Promise.resolve(() => watchers.delete(changed));
    },
  });
  const exitGate = createHostExitGate();
  const workbench = new DesktopWorkbench(
    windowHost,
    createWorkbenchAppearance(
      createConfigurationScope(webviewStorage, desktopSettingsKey),
    ),
    webviewStorage,
    {
      exitGate,
      Window: () => null,
      panelLayoutCompatibility: desktopPanelLayouts,
    },
  );
  registerDocumentPaths(workbench, documents);
  for (const panel of documentPanels(documents, workbench))
    workbench.register("panels", panel);
  for (const [id, label, Icon] of [
    ["git", "Git", FileDiffIcon],
    ["browser", "浏览器", GlobeIcon],
  ] as const)
    workbench.register("panels", {
      id,
      launcher: { label, description: label, Icon },
      View: ({ project }) => <p className="p-4 text-ui-sm">{project}</p>,
    });
  workbench.register("docks", {
    id: "terminal",
    launcher: { label: "终端", description: "终端", Icon: SquareTerminalIcon },
    View: ({ project, visible }) =>
      visible && (
        <div className="h-40 border-t border-line p-4 text-ui-sm">
          终端 {project}
        </div>
      ),
  });
  return {
    workbench,
    documents,
    /** 磁盘上的文件变了。 */
    changed: () => {
      for (const notify of watchers) notify();
    },
  };
}
