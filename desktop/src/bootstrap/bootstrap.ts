import * as agentRuntimePlugin from "../plugins/agentRuntime/index.ts";
import * as codeagentSdkPlugin from "../plugins/codeagentSdk/index.ts";
import { Context } from "cordis";
import { settingsStorageCategory } from "../plugins/diagnostics/service.ts";
import { installDesktopFoundation } from "./foundation.ts";
import type { AcpProcessHost, HostOptions } from "../plugins/host/types.ts";
import * as acpConnectionPlugin from "../plugins/acpConnection/index.ts";
import * as acpRuntimePlugin from "../plugins/acpRuntime/index.ts";
import * as projectPlugin from "../plugins/project/index.ts";
import { flushNativeConfiguration } from "../plugins/host/service.ts";
import type { ProjectService } from "../plugins/project/service.ts";
import type { AgentsService } from "../plugins/agents/service.ts";
import type { WorkbenchService } from "../plugins/workbench/service.ts";
import * as agentsPlugin from "../plugins/agents/index.ts";
import * as workbenchPlugin from "../plugins/workbench/index.ts";
import * as documentsPlugin from "../plugins/documents/index.ts";
import * as officePlugin from "../plugins/office/index.ts";
import * as tracePlugin from "../plugins/trace/index.ts";
import * as gitPlugin from "../plugins/git/index.ts";
import * as terminalPlugin from "../plugins/terminal/index.ts";
import * as workflowPlugin from "../plugins/workflow/index.ts";
import * as skillsPlugin from "../plugins/skills/index.ts";
import * as optimizationPlugin from "../plugins/optimization/index.ts";
import * as mcpPlugin from "../plugins/mcp/index.ts";
import * as marketplacePlugin from "../plugins/marketplace/index.ts";
import * as deskpilotPlugin from "../plugins/deskpilot/index.ts";
import * as accountPlugin from "../plugins/account/index.ts";
import * as toolsPlugin from "../plugins/tools/index.ts";
import * as updatesPlugin from "../plugins/updates/index.ts";
import * as browserPlugin from "../plugins/browser/index.ts";
import * as remoteProjectPlugin from "../plugins/remoteProject/index.ts";
import * as scheduledTasksPlugin from "../plugins/scheduledTasks/index.ts";
import * as taskBoardPlugin from "../plugins/taskBoard/index.ts";
import * as experimentsPlugin from "../plugins/experiments/index.ts";
import { bindExperiments } from "./experiments.ts";
import * as festivalPlugin from "../plugins/festival/index.ts";
import * as visualPlugin from "../plugins/visual/index.ts";
import * as wrappedPlugin from "../plugins/wrapped/index.ts";
import { desktopPanelLayouts } from "./panelLayouts.ts";
import { bindWorkbenchResume } from "./workbenchResume.ts";

export type DesktopSessionOperations = NonNullable<
  Parameters<typeof projectPlugin.apply>[1]["operations"]
>;

/** One root per main-window application, never per React mount. */
export function createDesktopRuntime(
  operations?: DesktopSessionOperations,
  processHost?: AcpProcessHost,
  diagnosticsSnapshot?: () => object,
  contribute?: (context: Context) => void | Promise<void>,
  options: {
    readonly createHostBackend?: HostOptions["createBackend"];
    readonly startProjectBackground?: boolean;
    readonly appearanceRoot?: HTMLElement;
    readonly suppressNativeContextMenu?: boolean;
    readonly observeWindowClose?: boolean;
  } = {},
) {
  const { startProjectBackground } = options;
  const context = new Context();
  const ready = (async () => {
    try {
      const foundation = await installDesktopFoundation(
        context,
        { acpProcess: processHost, createBackend: options.createHostBackend },
        diagnosticsSnapshot &&
          (() => ({
            ...diagnosticsSnapshot(),
            connections: context.acpConnection?.diagnostics() ?? [],
            agentRuntimes: context.agentRuntime?.diagnostics() ?? [],
          })),
        async (id) => context.acpConnection?.probe(id),
      );
      await context.plugin(workbenchPlugin, {
        createLogger: foundation.diagnostics.createLogger,
        registerAppearanceStorage: (scope, reset) =>
          foundation.diagnostics.registerStorage(
            settingsStorageCategory(
              "workbench.appearance",
              "界面外观设置",
              () => scope.read(),
              reset,
              scope.saveFailure,
            ),
          ),
        appearanceRoot: options.appearanceRoot,
        suppressNativeContextMenu: options.suppressNativeContextMenu,
        panelLayoutCompatibility: desktopPanelLayouts,
        shutdownWindow: options.observeWindowClose
          ? (force) => shutdown({ force })
          : undefined,
      });
      await context.plugin(acpConnectionPlugin);
      await context.plugin(agentRuntimePlugin);
      await context.plugin(agentsPlugin);
      await context.plugin(acpRuntimePlugin);
      await context.plugin(codeagentSdkPlugin);
      await context.plugin(projectPlugin, {
        operations,
        getLayout: () => context.workbench,
        startBackground: startProjectBackground,
      });
      await context.plugin(documentsPlugin);
      await context.plugin(officePlugin);
      await context.plugin(tracePlugin);
      await context.plugin(gitPlugin);
      await context.plugin(terminalPlugin, {
        restoreTabs: options.observeWindowClose === true,
      });
      await context.plugin(workflowPlugin);
      await context.plugin(skillsPlugin);
      await context.plugin(optimizationPlugin);
      await context.plugin(mcpPlugin);
      await context.plugin(marketplacePlugin);
      await context.plugin(deskpilotPlugin);
      await context.plugin(accountPlugin);
      await context.plugin(toolsPlugin);
      await context.plugin(updatesPlugin);
      await context.plugin(browserPlugin);
      await context.plugin(remoteProjectPlugin);
      await context.plugin(visualPlugin);
      await context.plugin(wrappedPlugin);
      // 只是点缀，装不上也不影响启动。
      await Promise.resolve(context.plugin(festivalPlugin)).catch(
        (cause: unknown) => console.error("节日装扮没有装上", cause),
      );
      if (import.meta.env.VITE_FULL_OFFLINE === "1" && context.host.voice) await context.plugin(await import("../plugins/voiceInput/index.ts"));
      await contribute?.(context);
      await context.plugin(scheduledTasksPlugin);
      await context.plugin(taskBoardPlugin);
      // 实验性功能默认关闭，在设置里打开后才按需加载并装上。
      await context.plugin(experimentsPlugin);
      await bindExperiments(context, {
        supervisor: () => import("../plugins/supervisor/index.ts"),
      });
      context.project.sessions.resumePendingDeletions?.();
      if (options.observeWindowClose)
        context.effect(
          () => bindWorkbenchResume(context),
          "desktop:workbench-resume",
        );
      return {
        ...foundation,
        acpConnection: context.acpConnection,
        acpRuntime: context.acpRuntime,
        agentRuntime: context.agentRuntime,
        codeagentSdk: context.codeagentSdk,
        project: context.project,
        agents: context.agents,
        workbench: context.workbench,
        documents: context.documents,
        git: context.git,
        terminal: context.terminal,
        workflow: context.workflow,
        skills: context.skills,
        optimization: context.optimization,
        account: context.account,
        updates: context.updates,
        remoteProject: context.remoteProject,
      };
    } catch (error) {
      await context.fiber.dispose();
      throw error;
    }
  })();
  let stopping: Promise<void> | undefined;
  function shutdown(options: { force?: boolean } = {}): Promise<void> {
    return (stopping ??= (async () => {
      const errors: unknown[] = [];
      try {
        await ready;
        try {
          await context.optimization?.shutdown();
        } catch (error) {
          errors.push(error);
        }
        try {
          await context.project?.shutdown(options);
        } catch (error) {
          errors.push(error);
        }
        try {
          await context.agentRuntime?.shutdown(options);
        } catch (error) {
          errors.push(error);
        }
        try {
          await context.agents?.shutdown();
        } catch (error) {
          errors.push(error);
        }
        try {
          await context.acpConnection?.shutdown();
        } catch (error) {
          errors.push(error);
        }
      } catch (error) {
        errors.push(error);
      }
      await flushNativeConfiguration();
      try {
        await context.fiber.dispose();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length)
        throw new AggregateError(errors, "Desktop runtime shutdown failed");
    })());
  }
  return {
    ready,
    get project(): ProjectService | undefined {
      return context.project;
    },
    get agents(): AgentsService | undefined {
      return context.agents;
    },
    get workbench(): WorkbenchService | undefined {
      return context.workbench;
    },
    subscribeWorkbench(listener: () => void): () => void {
      let current = context.workbench;
      return context.on("internal/service", (name) => {
        if (name !== "workbench") return;
        const next = context.workbench;
        if (next === current) return;
        current = next;
        listener();
      });
    },
    shutdown,
  };
}
