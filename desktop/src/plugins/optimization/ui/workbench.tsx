import type { Context } from "cordis";
import { OptimizationView } from "./OptimizationView.tsx";
import { knownWorkspacePaths } from "../../project/service.ts";
export const name = "optimization-workbench";
export const inject = [
  "optimization",
  "host",
  "agents",
  "project",
  "workbench",
];
export function apply(ctx: Context): void {
  const { optimization, host, agents, project, workbench } = ctx;
  function CapabilityOptimizationPage() {
    return (
      <OptimizationView
        service={optimization}
        host={host}
        agents={agents}
        currentModel={() =>
          project.conversation.foreground.session.getState().currentModelId
        }
        toolPaths={() => project.projects.workspace.getState().toolPaths}
        projects={() =>
          knownWorkspacePaths(project.projects.workspace.getState())
        }
        notify={(message) =>
          workbench.showToast({ message, variant: "danger" })
        }
      />
    );
  }
  optimization.View = CapabilityOptimizationPage;
  ctx.effect(
    () =>
      workbench.registerExit({
        id: "optimization",
        describeWork: () =>
          optimization.state
            .getState()
            .jobs.some(
              (job) => job.status === "running" || job.status === "planning",
            )
            ? "能力优化任务正在运行"
            : null,
        prepare: () => optimization.shutdown(),
      }),
    "optimization:exit",
  );
}
