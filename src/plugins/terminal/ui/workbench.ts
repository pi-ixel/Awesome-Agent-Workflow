import type { CodeLink } from "../rendering/terminalLinks.ts";
import { createElement } from "react";
import type { TerminalService } from "../service.ts";
import type { Context } from "cordis";
import type { WorkbenchContributions } from "../../workbench/types.ts";
import type { HostStorage } from "../../host/types.ts";
import { SquareTerminalIcon } from "../../../shared/ui/icons.tsx";
import {
  pathKey,
  projectFolderPath,
  resolveFileReference,
  insidePath,
} from "../../../shared/panelPaths.ts";
import { registerTerminalExit } from "../pty/lifecycle.ts";
import { TerminalPanel } from "./TerminalPanel.tsx";
import {
  ToolProjectSelector,
  useToolProject,
  type ToolProjectSource,
} from "../../../shared/ui/ToolProjectSelector.tsx";

export function terminalDock(
  terminal: TerminalService,
  openExternal: (url: string) => Promise<void>,
  scope?: ToolProjectSource,
  storage?: HostStorage,
  codeLink?: CodeLink,
): WorkbenchContributions["docks"] {
  return {
    id: "terminal",
    launcher: {
      label: "终端",
      description: "在底部打开终端面板",
      Icon: SquareTerminalIcon,
      order: 20,
    },
    View: (props) => {
      const selection = useToolProject(props.project, scope);
      return createElement(TerminalPanel, {
        ...props,
        codeLink,
        terminal,
        storage,
        openExternal,
        project: selection.project,
        projectSelector:
          selection.project && selection.projects.length > 1
            ? createElement(ToolProjectSelector, {
                label: "终端项目",
                paths: selection.projects,
                value: selection.project,
                onChange: (path) => {
                  selection.select(path);
                  const tab = terminal.tabs
                    .getState()
                    .tabs.find((item) => item.project === path);
                  if (tab) terminal.selectTab(tab.id);
                  else terminal.openShellTab(path);
                },
              })
            : undefined,
      });
    },
  };
}

export const name = "terminal-workbench";
export const inject = ["terminal", "workbench", "project", "host"];

export function apply(ctx: Context): void {
  const { terminal, workbench, project } = ctx;
  ctx.effect(
    () =>
      workbench.register(
        "docks",
        terminalDock(
          terminal,
          workbench.openExternal,
          project.projects.workspace,
          ctx.host.storage,
          (owner, ref) => {
            // 插件页面上的会话不在用户的项目里，按右侧边栏看的项目打开。
            const readActive = () =>
              workbench.navigation.getState().borrowed
                ? workbench.navigation.getState().contextPath
                : project.projects.workspace.getState().activePath;
            const active = readActive();
            const grant = ctx.host.files.navigationScope?.getSnapshot();
            if (
              !active ||
              !grant ||
              ![grant.root, ...grant.related].some(
                (r) => pathKey(r) === pathKey(projectFolderPath(owner)),
              )
            )
              return;
            const file = resolveFileReference(projectFolderPath(owner), ref);
            if (!file?.line || !insidePath(projectFolderPath(owner), file.path))
              return;
            const current = () =>
              grant.current() && readActive() === active;
            return () => {
              if (current())
                void grant.location(file.path).then((target) => {
                  if (target && current())
                    void workbench.openPath(active, target, file.line, current);
                });
            };
          },
        ),
      ),
    "terminal:workbench-dock",
  );
  ctx.effect(
    () => registerTerminalExit(workbench, terminal),
    "terminal:window-exit",
  );
  ctx.effect(
    () =>
      project.projects.registerProjectClose({
        id: "terminal",
        check: () => true,
        closed: (path) => {
          const folder = projectFolderPath(path);
          const workspace = project.projects.workspace.getState();
          const paths = [
            ...workspace.pinnedPaths,
            ...workspace.recentWorkspaces.map((entry) => entry.path),
          ];
          const isShared = paths.some(
            (other) =>
              pathKey(other) !== pathKey(path) &&
              (pathKey(projectFolderPath(other)) === pathKey(folder) ||
                workspace.projectFolders?.[pathKey(other)]?.relatedPaths.some(
                  (related) => pathKey(related) === pathKey(folder),
                )),
          );
          if (!isShared) return terminal.closeTabs(folder);
        },
      }),
    "terminal:project-close",
  );
}
