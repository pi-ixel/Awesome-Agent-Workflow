import { createStore, useStore } from "zustand";
import {
  isAbsolutePath,
  isRemoteProjectPath,
  pathKey,
  pathName,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import type { HostService } from "../../host/service.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import type { ProjectService } from "../service.ts";
import { knownWorkspacePaths } from "../workspace/knownPaths.ts";
import type { WorkspaceSnapshot } from "../workspace/types.ts";
import { openProjectOverview } from "./addProjectFlow.ts";

export function explorerProjectMatches(
  workspace: WorkspaceSnapshot,
  path: string,
): string[] {
  const root = pathKey(path);
  return knownWorkspacePaths(workspace).filter(
    (key) => pathKey(projectFolderPath(key)) === root,
  );
}

export function createExplorerProjectEntry(
  project: Pick<ProjectService, "projects" | "sessions" | "isActive">,
  workbench: Pick<
    WorkbenchService,
    "navigation" | "navigationGuard" | "showToast"
  >,
  host: Pick<HostService, "notifications"> & {
    files: Pick<HostService["files"], "stat">;
  },
) {
  const pending = createStore<{ path: string; matches: string[] } | null>(
    () => null,
  );
  let sequence = 0;
  let active = true;
  const isCurrent = (ticket: number) =>
    active && project.isActive() && sequence === ticket;
  const reportError = () =>
    workbench.showToast({
      message: "无法打开所选文件夹，请确认它仍然存在且可以访问。",
      variant: "warn",
    });

  async function open(
    path: string,
    existing: string | undefined,
    ticket: number,
  ) {
    const isActive = () => isCurrent(ticket);
    if (
      !isActive() ||
      !(await workbench.navigationGuard.confirm()) ||
      !isActive()
    )
      return;
    if (
      existing &&
      !explorerProjectMatches(
        project.projects.workspace.getState(),
        path,
      ).includes(existing)
    ) {
      workbench.showToast({
        message: "该项目已移除，请从资源管理器重新打开。",
        variant: "warn",
      });
      return;
    }
    if (existing) project.projects.selectWorkspace(existing);
    openProjectOverview(project, workbench, path, existing, isActive);
  }

  async function receive(path: string, ticket: number) {
    if (
      !isAbsolutePath(path) ||
      isRemoteProjectPath(path) ||
      !(await host.files.stat(path)).directory
    )
      throw new Error("目录不可用");
    if (!isCurrent(ticket)) return;
    const matches = explorerProjectMatches(
      project.projects.workspace.getState(),
      path,
    );
    if (matches.length > 1) {
      pending.setState({ path, matches });
    } else {
      await open(path, matches[0], ticket);
    }
  }

  return {
    attach(this: void) {
      const ready = host.notifications.listen(({ actionId, extra }) => {
        if (
          !active ||
          actionId !== "open-project" ||
          typeof extra?.path !== "string"
        )
          return;
        pending.setState(null, true);
        const ticket = ++sequence;
        void receive(extra.path, ticket).catch(() => {
          if (isCurrent(ticket)) reportError();
        });
      });
      void ready.catch(() => {
        if (active)
          workbench.showToast({
            message: "资源管理器打开项目入口暂不可用。",
            variant: "warn",
          });
      });
      return () => {
        active = false;
        void ready.then((release) => release()).catch(() => undefined);
      };
    },
    View(this: void) {
      const choice = useStore(pending);
      const workspace = useStore(project.projects.workspace);
      if (!choice) return null;
      const dismiss = () => pending.setState(null, true);
      return (
        <ModalShell label="选择项目" onDismiss={dismiss}>
          <div className="flex flex-col gap-3 p-5">
            <h2 className="text-ui-lg font-semibold text-ink">选择项目</h2>
            <p className="break-all text-ui-sm text-ink-soft">{choice.path}</p>
            {choice.matches.map((key) => {
              const folders = workspace.projectFolders?.[pathKey(key)];
              return (
                <NavigationRow
                  key={key}
                  onClick={() => {
                    const ticket = sequence;
                    dismiss();
                    void open(choice.path, key, ticket).catch(() => {
                      if (isCurrent(ticket)) reportError();
                    });
                  }}
                >
                  <span className="flex min-w-0 flex-col items-start gap-0.5">
                    <span className="text-ui-sm font-medium">
                      {folders?.name || pathName(choice.path) || choice.path}
                    </span>
                    {folders?.relatedPaths.map((path) => (
                      <span
                        key={path}
                        className="break-all text-ui-xs text-ink-soft"
                      >
                        {path}
                      </span>
                    ))}
                  </span>
                </NavigationRow>
              );
            })}
            <ActionButton
              size="regular"
              tone="secondary"
              className="self-end"
              onClick={dismiss}
            >
              取消
            </ActionButton>
          </div>
        </ModalShell>
      );
    },
  };
}
