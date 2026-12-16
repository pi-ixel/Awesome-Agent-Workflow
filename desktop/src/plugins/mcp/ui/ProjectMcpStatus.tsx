import type {
  RuntimeMcp,
  RuntimeMcpSnapshot,
} from "../../../contracts/mcp/runtime.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { connection, ownership } from "./runtimeLabels.ts";

const configuration = {
  saved: "配置已保存",
  disabled: "配置已停用",
  removed: "配置已移除",
  unknown: "配置待核对",
};

export function ProjectMcpStatus({
  runtime,
  state,
}: {
  runtime: RuntimeMcp;
  state: RuntimeMcpSnapshot;
}) {
  const failures = state.entries.filter(
    (entry) => entry.issue && entry.connection !== "login",
  );
  return (
    <section aria-label="项目 MCP 运行状态" className="space-y-1.5 text-ui-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-medium text-ink">项目 MCP 运行状态</h2>
        {state.pending && (
          <span role="status" className="text-ink-mute">
            正在核对…
          </span>
        )}
        <ActionButton
          tone="secondary"
          size="compact"
          disabled={state.pending}
          onClick={() => void runtime.refresh()}
        >
          重新核对
        </ActionButton>
      </div>
      <p className="text-ui-caption text-ink-mute">
        托管服务须按项目启用。会话独立连接，工具未就绪时仍可聊天。SSH
        未完成验证时禁止本地替代。
      </p>
      {state.issue && (
        <p role="alert" className="text-warn-ink">
          {state.issue}。上次状态可能已过期。
        </p>
      )}
      {state.entries.length > 0 && (
        <Disclosure
          defaultOpen={failures.length > 0}
          layout="row"
          className="text-ink-mute"
          summary={`查看 ${state.entries.length} 项配置、连接、授权和调用记录${failures.length ? ` · ${failures.length} 项待处理` : ""}`}
        >
          <ul className="mt-1 divide-y divide-line">
            {state.entries.map((entry) => (
              <li key={entry.name} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1 space-y-0.5 break-words">
                  <p className="text-ink">
                    {entry.name} · {ownership[entry.ownership]}
                    {entry.ownership !== "elsewhere" && ` · ${entry.source}`}
                  </p>
                  {entry.ownership !== "elsewhere" && (
                    <p className="text-ui-caption text-ink-mute">
                      {configuration[entry.configuration]} ·{" "}
                      {entry.connection === "connected" &&
                      !entry.isWorkspaceVisible &&
                      entry.invocation !== "succeeded"
                        ? "已连接，当前会话可用性待核实"
                        : connection[entry.connection]}{" "}
                      · {entry.isWorkspaceVisible && "工作区可见 · "}
                      {entry.permissionDecision === "approved"
                        ? "本次已授权"
                        : entry.permissionDecision === "denied"
                          ? "本次已拒绝"
                          : entry.invocation === "succeeded"
                            ? "本会话曾可用"
                            : "会话权限未确认"}{" "}
                      · {entry.invokedTool && `${entry.invokedTool} · `}
                      {entry.invocation === "succeeded"
                        ? "上次调用成功"
                        : entry.invocation === "failed"
                          ? "上次调用失败"
                          : "尚无调用证据"}
                    </p>
                  )}
                  {entry.issue && (
                    <p className="text-ui-caption text-warn-ink">
                      {entry.issue}
                    </p>
                  )}
                </div>
                {entry.issue && entry.connection !== "login" && (
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    disabled={state.pending}
                    aria-label={`重试 ${entry.name}`}
                    onClick={() => void runtime.refresh(entry.name)}
                  >
                    重试
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  );
}
