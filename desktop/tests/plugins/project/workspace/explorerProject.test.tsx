import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand";
import type { HostNotifications } from "../../../../src/plugins/host/types.ts";
import type { ProjectService } from "../../../../src/plugins/project/service.ts";
import { createExplorerProjectEntry } from "../../../../src/plugins/project/ui/explorerProject.tsx";
import { projectOverviewPageId } from "../../../../src/plugins/project/workspace/pageIds.ts";
import type { WorkspaceSnapshot } from "../../../../src/plugins/project/workspace/types.ts";
import type { WorkbenchService } from "../../../../src/plugins/workbench/service.ts";
import { newProjectPath, pathKey } from "../../../../src/shared/panelPaths.ts";

const path = "D:\\中文 项目";
const initial: WorkspaceSnapshot = {
  recentWorkspaces: [],
  removedProjects: [],
  pinnedPaths: [],
  pinnedSessions: [],
  starredSessions: [],
  selectedPath: null,
  activePath: null,
  toolPaths: {},
  lastConnectError: null,
};

function setup(snapshot: WorkspaceSnapshot = initial, directory = true) {
  const workspace = createStore(() => snapshot);
  const registerProject = vi.fn(() => path);
  const selectWorkspace = vi.fn();
  const preloadSessionList = vi.fn(() => Promise.resolve());
  const openView = vi.fn();
  const confirm = vi.fn(() => Promise.resolve(true));
  const showToast = vi.fn();
  const project = {
    isActive: () => true,
    projects: {
      workspace,
      registerProject,
      selectWorkspace,
    } as unknown as ProjectService["projects"],
    sessions: { preloadSessionList } as unknown as ProjectService["sessions"],
  };
  const workbench = {
    navigation: createStore(() => ({
      openView,
    })) as unknown as WorkbenchService["navigation"],
    navigationGuard: {
      confirm,
    } as unknown as WorkbenchService["navigationGuard"],
    showToast,
  };
  const listeners = new Set<Parameters<HostNotifications["listen"]>[0]>();
  const notifications: HostNotifications = {
    isAvailable: () => true,
    listen: (receive) => {
      listeners.add(receive);
      return Promise.resolve(() => {
        listeners.delete(receive);
        return Promise.resolve();
      });
    },
    ensurePermission: () => Promise.resolve(false),
    send: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };
  const entry = createExplorerProjectEntry(project, workbench, {
    notifications,
    files: {
      stat: () =>
        Promise.resolve({
          path,
          name: "中文 项目",
          directory,
          symlink: false,
        }),
    },
  });
  const detach = entry.attach();
  const request = (target = path) => {
    for (const listener of listeners)
      listener({ actionId: "open-project", extra: { path: target } });
  };
  return {
    entry,
    detach,
    request,
    registerProject,
    selectWorkspace,
    openView,
    confirm,
    showToast,
  };
}

describe("从资源管理器打开项目", () => {
  it("把新目录添加到项目，并打开项目总览", async () => {
    const f = setup();
    f.request();
    await waitFor(() =>
      expect(f.openView).toHaveBeenCalledWith(
        projectOverviewPageId,
        path,
        expect.any(Function),
      ),
    );
    expect(f.registerProject).toHaveBeenCalledExactlyOnceWith(path, {
      name: "",
      relatedPaths: [],
    });
    f.detach();
  });

  it("复用拥有同一主目录的已有项目", async () => {
    const existing = newProjectPath(path);
    const f = setup({ ...initial, pinnedPaths: [existing] });
    f.request("d:/中文 项目/");
    await waitFor(() =>
      expect(f.selectWorkspace).toHaveBeenCalledExactlyOnceWith(existing),
    );
    expect(f.registerProject).not.toHaveBeenCalled();
    f.detach();
  });

  it("多个项目共用主目录时，点击选择后才打开对应项目", async () => {
    const first = newProjectPath(path);
    const second = newProjectPath(path);
    const f = setup({
      ...initial,
      pinnedPaths: [first, second],
      projectFolders: {
        [pathKey(first)]: { name: "项目甲", relatedPaths: [] },
        [pathKey(second)]: { name: "项目乙", relatedPaths: ["D:/关联目录"] },
      },
    });
    render(<f.entry.View />);
    f.request();
    const option = await screen.findByRole("button", { name: /项目乙/ });
    expect(f.openView).not.toHaveBeenCalled();
    fireEvent.click(option);
    await waitFor(() =>
      expect(f.openView).toHaveBeenCalledWith(
        projectOverviewPageId,
        second,
        expect.any(Function),
      ),
    );
    f.detach();
  });

  it("目录不可用时提示，导航取消时也不创建项目", async () => {
    const invalid = setup(initial, false);
    invalid.request();
    await waitFor(() => expect(invalid.showToast).toHaveBeenCalledOnce());
    expect(invalid.registerProject).not.toHaveBeenCalled();
    invalid.detach();

    const cancelled = setup();
    cancelled.confirm.mockResolvedValue(false);
    cancelled.request();
    await waitFor(() => expect(cancelled.confirm).toHaveBeenCalledOnce());
    expect(cancelled.registerProject).not.toHaveBeenCalled();
    cancelled.detach();
  });
});
