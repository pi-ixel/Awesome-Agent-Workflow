import type { Context } from "cordis";
import { useMemo, useSyncExternalStore } from "react";
import { ActivityIcon } from "../../../shared/ui/icons.tsx";
import { pathKey } from "../../../shared/panelPaths.ts";
import { TracePanel } from "./TracePanel.tsx";
export const name = "trace-workbench";
export const inject = ["trace", "project", "workbench"];
export function apply(ctx: Context) {
  const session = ctx.project.conversation.foreground.session;
  const resolve = (project: string) => {
    // 会话不在这个项目里时（如 Supervisor 的对话），看它自己的工作区。
    const { scopes } = ctx.workbench.panels.getState();
    const target = ctx.project.sessions.foregroundSessionSource?.(
      scopes[pathKey(project)]?.workspace ?? project,
    );
    return target &&
      ["codeagent", "chrys"].includes(target.agentId) &&
      target.sessionId &&
      target.cwd
      ? target
      : undefined;
  };
  const key = (project: string) => {
    const target = resolve(project);
    return target
      ? JSON.stringify([
          target.agentId,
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
        const live = useSyncExternalStore(session.subscribe, () => {
          const state = session.getState();
          if (
            !visible ||
            !target ||
            state.activeSessionId !== target.sessionId ||
            !state.isAgentRunning ||
            state.recovery.state !== "idle" ||
            state.connectionFailure
          )
            return "";
          const ids: string[] = [];
          for (let i = state.items.length - 1; i >= 0; i--) {
            const item = state.items[i];
            if (item?.kind === "user") break;
            if (item?.kind === "tool" && item.status === "in_progress")
              ids.push(item.toolCallId);
          }
          return ids.length ? JSON.stringify(ids) : "";
        });
        const active = useMemo(
          () => new Set<string>(live ? (JSON.parse(live) as string[]) : []),
          [live],
        );
        return id && target ? (
          <TracePanel
            key={id}
            target={target}
            visible={visible}
            service={ctx.trace}
            watch={ctx.project.sessions.watchEvents}
            active={active}
          />
        ) : (
          <p className="p-4 text-ui-sm text-ink-mute">
            请选择本机 CodeAgent 或 iCode 会话。
          </p>
        );
      },
    }),
  );
}
