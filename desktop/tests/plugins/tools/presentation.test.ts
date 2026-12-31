import { beforeEach, expect, it, vi } from "vitest";
import { createStore } from "zustand";
import type {
  HostService,
  ToolPanelHost,
} from "../../../src/plugins/host/service.ts";
import type { PersonalTool } from "../../../src/plugins/tools/types.ts";
import { createToolPresentation } from "../../../src/plugins/tools/ui/presentation.ts";
import { createRightPanelStore } from "../../../src/plugins/workbench/layout/rightPanelStore.ts";
import { sampleTool } from "../../fixtures/sampleTool.ts";
import { fakeWorkshop } from "./fakeWorkshop.ts";

const project = "e:/aaw/project";
const toolId = sampleTool.id;
const tabId = `tool-runtime:${toolId}`;

function setup(isSupported = true) {
  const panels = createRightPanelStore(sessionStorage, {
    pending: () => false,
    confirm: () => Promise.resolve(true),
    guard: () => true,
    isActive: () => true,
    register: () => () => {},
    run: (action) => action(),
  });
  const openTool = vi
    .fn<HostService["openTool"]>()
    .mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);
  const showProject = vi.fn<(path: string) => void>();
  let requestTab: Parameters<ToolPanelHost["onTabRequested"]>[0] | undefined;
  const host = {
    isNative: () => true,
    openTool,
    toolPanels: {
      isSupported: () => isSupported,
      attach: () => Promise.resolve(),
      layout: () => Promise.resolve(true),
      close,
      onWindowOpened: () => Promise.resolve(() => {}),
      onTabRequested: (
        open: Parameters<ToolPanelHost["onTabRequested"]>[0],
      ) => {
        requestTab = open;
        return Promise.resolve(() => {
          requestTab = undefined;
        });
      },
    },
  };
  const tools = {
    state: createStore<readonly PersonalTool[]>(() => [
      { package: sampleTool },
    ]),
  };
  const view = createToolPresentation({
    host,
    panels: panels.snapshot,
    tools,
    workshop: fakeWorkshop(),
    showProject,
  });
  return {
    ...view,
    panels,
    openTool,
    close,
    showProject,
    requestTab: (viewKey: string) => requestTab?.({ toolId, viewKey }),
  };
}

beforeEach(() => sessionStorage.clear());

it("已安装工具用同一个标签 ID 打开，重复点击聚焦已有标签", async () => {
  const view = setup();
  const request = { toolId, target: "tab", project } as const;
  await view.service.openTool(request);
  view.panels.store.getState().tool(project, "tools");
  await view.service.openTool(request);
  const panel = view.panels.snapshot.getState().projects[project];
  expect(panel?.active).toBe(tabId);
  expect(panel?.tabs.filter((tab) => tab.id === tabId)).toHaveLength(1);
  expect(view.openTool).not.toHaveBeenCalled();
});

it("切换到其他标签保留工具会话，关闭工具标签时交给宿主释放", async () => {
  const view = setup();
  const unwatch = view.watch();
  await view.service.openTool({ toolId, target: "tab", project });
  view.panels.store.getState().tool(project, "tools");
  expect(view.close).not.toHaveBeenCalled();
  view.panels.store.getState().closeTab(project, tabId);
  await vi.waitFor(() =>
    expect(view.close).toHaveBeenCalledWith(
      toolId,
      JSON.stringify([project, toolId]),
    ),
  );
  unwatch();
});

it("启动器再次打开已在右栏运行的工具时激活原标签", async () => {
  const view = setup();
  const unwatch = view.watch();
  await view.service.openTool({ toolId, target: "tab", project });
  view.panels.store.getState().tool(project, "tools");
  view.requestTab(JSON.stringify([project, toolId]));
  expect(view.showProject).toHaveBeenCalledWith(project);
  expect(view.panels.snapshot.getState().projects[project]?.active).toBe(tabId);
  expect(view.openTool).not.toHaveBeenCalled();
  expect(view.close).not.toHaveBeenCalled();
  unwatch();
});

it("独立窗口打开失败时保留已有工具标签，成功后再关闭标签", async () => {
  const view = setup();
  await view.service.openTool({ toolId, target: "tab", project });
  view.openTool.mockRejectedValueOnce(new Error("窗口创建失败"));
  const request = { toolId, target: "window" } as const;
  await expect(view.service.openTool(request)).rejects.toThrow("窗口创建失败");
  const tab = () => view.panels.snapshot.getState().projects[project]?.tabs;
  expect(tab()).toEqual([expect.objectContaining({ id: tabId })]);
  await view.service.openTool(request);
  expect(tab()).toEqual([]);
});

it("不支持标签承载的平台可以用同一接口打开独立窗口", async () => {
  const view = setup(false);
  await view.service.openTool({ toolId, target: "tab", project });
  expect(view.openTool).toHaveBeenCalledWith(
    toolId,
    `E:/AAW/tools/installed/${toolId}`,
  );
  expect(view.panels.snapshot.getState().projects).toEqual({});
});

it("不同项目的右栏各自保留同一工具的入口", async () => {
  const view = setup();
  await view.service.openTool({ toolId, target: "tab", project });
  await view.service.openTool({
    toolId,
    target: "tab",
    project: "e:/aaw/other",
  });
  expect(view.panels.snapshot.getState().projects[project]?.active).toBe(tabId);
  expect(view.openTool).not.toHaveBeenCalled();
});
