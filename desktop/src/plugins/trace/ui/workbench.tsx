import type { Context } from "cordis";
import { useSyncExternalStore } from "react";
import { ActivityIcon } from "../../../shared/ui/icons.tsx";
import { TracePanel } from "./TracePanel.tsx";
export const name = "trace-workbench";
export const inject = ["trace", "project", "workbench"];
export function apply(ctx: Context) {
  const session = ctx.project.conversation.foreground.session;
  const resolve = (project: string) => {
    const target = ctx.project.sessions.foregroundSessionSource?.(project);
    return target?.agentId === "codeagent" && target.sessionId && target.cwd
      ? target
      : undefined;
  };
  const key = (project: string) => {
    const target = resolve(project);
    return target
      ? JSON.stringify([
          target.workspacePath,
          target.agentKey,
          target.sessionId,
          target.cwd,
        ])
      : "";
  };
  ctx.effect(() =>
    ctx.workbench.register("panels", {
      id: "trace",
      keepMounted: true,
      launcher: {
        label: "轨迹",
        description: "查看当前会话的执行步骤、子代理和文件操作",
        Icon: ActivityIcon,
        availability: {
          subscribe: session.subscribe,
          available: (project) => !!key(project),
        },
      },
      View: ({ project, visible }) => {
        const id = useSyncExternalStore(session.subscribe, () => key(project));
        const target = resolve(project);
        return id && target ? (
          <TracePanel
            key={id}
            target={target}
            visible={visible}
            service={ctx.trace}
            watch={ctx.project.sessions.watchEvents}
          />
        ) : (
          <p className="p-4 text-ui-sm text-ink-mute">
            请选择本机 CodeAgent 会话。
          </p>
        );
      },
    }),
  );
}
