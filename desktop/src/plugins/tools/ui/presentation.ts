import { pathKey } from "../../../shared/panelPaths.ts";
import type { HostService, ToolPanelBounds } from "../../host/service.ts";
import type {
  RightPanelState,
  WorkbenchLayout,
} from "../../workbench/types.ts";
import { serializeToolOp } from "../runtime/versions.ts";
import type { ToolsService } from "../service.ts";
import type { WorkshopService } from "./workshop.ts";

declare module "cordis" {
  interface Context {
    toolPresentation: ToolPresentation;
  }
}

export type ToolOpenRequest =
  | { readonly toolId: string; readonly target: "window" }
  | {
      readonly toolId: string;
      readonly target: "tab";
      readonly project: string;
    };

/** AAW 内其他入口用同一个接口打开已安装的工具。 */
export interface ToolPresentation {
  openTool(request: ToolOpenRequest): Promise<void>;
}

export const runtimeTabKind = "tool-runtime";
const runtimeTabId = (toolId: string) => `${runtimeTabKind}:${toolId}`;
const viewKey = (project: string, toolId: string) =>
  JSON.stringify([pathKey(project), toolId]);

interface ToolPanelIdentity {
  readonly project: string;
  readonly toolId: string;
}

const queue = <T>(toolId: string, task: () => Promise<T>) =>
  serializeToolOp(`presentation:${toolId}`, task);

function toolTabs(state: RightPanelState): ToolPanelIdentity[] {
  return Object.entries(state.projects).flatMap(([project, panel]) =>
    panel.tabs.flatMap((tab) =>
      tab.kind === runtimeTabKind && typeof tab.data?.toolId === "string"
        ? [{ project, toolId: tab.data.toolId }]
        : [],
    ),
  );
}

export function createToolPresentation({
  host,
  panels,
  tools,
  workshop,
}: {
  host: Pick<HostService, "isNative" | "openTool" | "toolPanels">;
  panels: WorkbenchLayout["panels"];
  tools: Pick<ToolsService, "state">;
  workshop: Pick<WorkshopService, "resolveOpenDir">;
}) {
  const native =
    host.isNative() && host.toolPanels?.isSupported()
      ? host.toolPanels
      : undefined;

  function closeTabs(toolId: string, keepProject?: string) {
    const state = panels.getState();
    for (const tab of toolTabs(state)) {
      if (tab.toolId === toolId && tab.project !== keepProject) {
        state.closeTab(tab.project, runtimeTabId(toolId));
      }
    }
  }

  const service: ToolPresentation = {
    async openTool(request) {
      if (!host.isNative()) throw new Error("请在 AAW 桌面版中打开工具。");
      const { toolId } = request;
      const entry = tools.state
        .getState()
        .find((item) => item.package.id === toolId);
      if (!entry) throw new Error("这个工具已卸载。");
      if (request.target === "tab" && native) {
        const project = pathKey(request.project);
        closeTabs(toolId, project);
        panels.getState().openTab(project, {
          id: runtimeTabId(toolId),
          kind: runtimeTabKind,
          data: { toolId, name: entry.package.name },
        });
      } else {
        await queue(toolId, async () => {
          await host.openTool(toolId, await workshop.resolveOpenDir(toolId));
        });
        closeTabs(toolId);
      }
    },
  };

  async function attach({ project, toolId }: ToolPanelIdentity): Promise<void> {
    if (!native) throw new Error("请在独立窗口打开这个工具。");
    return queue(toolId, async () => {
      const dir = await workshop.resolveOpenDir(toolId);
      await native.attach(toolId, dir, viewKey(project, toolId));
    });
  }

  function layout(identity: ToolPanelIdentity, bounds: ToolPanelBounds | null) {
    const { project, toolId } = identity;
    if (!native) return Promise.resolve(false);
    return queue(toolId, () =>
      native.layout(toolId, viewKey(project, toolId), bounds),
    );
  }

  function watch() {
    if (!native) return () => {};
    const offPanels = panels.subscribe((next, previous) => {
      const remaining = new Set(
        toolTabs(next).map((tab) => viewKey(tab.project, tab.toolId)),
      );
      for (const tab of toolTabs(previous)) {
        const key = viewKey(tab.project, tab.toolId);
        if (remaining.has(key)) continue;
        void queue(tab.toolId, () => native.close(tab.toolId, key)).catch(
          console.warn,
        );
      }
    });
    const offWindow = native.onWindowOpened(closeTabs);
    void offWindow.catch(console.warn);
    return () => {
      offPanels();
      void offWindow.then((off) => off()).catch(console.warn);
    };
  }

  function resetTabs() {
    for (const { toolId } of toolTabs(panels.getState())) closeTabs(toolId);
  }

  return {
    service,
    watch,
    attach,
    layout,
    resetTabs,
    supportsTabs: Boolean(native),
  };
}

export type ToolPanelPresentation = ReturnType<typeof createToolPresentation>;
