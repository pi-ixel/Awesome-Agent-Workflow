import { useMemo } from "react";
import { useStore } from "zustand";
import type { BrandIconSource } from "../../../shared/ui/BrandIcon.tsx";
import type { AgentsService } from "../service.ts";
import type {
  AgentExecutableConfiguration,
  AgentRuntimeMode,
} from "../types.ts";

/** 会话 Agent 列表的一行（内置、本机发现、自定义三种来源同一形状）。 */
export interface AgentRow {
  /** 只有界面状态按行区分。会话、草稿、历史仍使用原 Agent 身份。 */
  readonly key: string;
  readonly agentId: string;
  readonly mode?: AgentRuntimeMode;
  readonly configuration?: AgentExecutableConfiguration;
  readonly name: string;
  readonly icon?: BrandIconSource;
  readonly source: "builtin" | "discovered" | "custom";
  readonly command: string;
  readonly isSelected: boolean;
}

/** 路径草稿还没用到连接上。 */
export const hasPendingPath = ({ configuration }: AgentRow): boolean =>
  configuration?.appliedValue !== undefined &&
  configuration.appliedValue !== configuration.value;

export interface RowStatus {
  readonly label: string;
  readonly tone: "ok" | "warn" | "danger" | "info" | "neutral";
}

/** 名称下面那行：这个 Agent 现在能不能用。没有可说的就不显示。 */
export function rowStatus(row: AgentRow): RowStatus | undefined {
  const { configuration } = row;
  if (configuration?.install?.progress)
    return { label: "安装中", tone: "info" };
  if (hasPendingPath(row)) return { label: "路径待应用", tone: "warn" };
  if (configuration?.probing) return { label: "检测中", tone: "neutral" };
  if (configuration?.statusBadge) return configuration.statusBadge;
  if (configuration?.detectedPath) return { label: "已安装", tone: "ok" };
  if (configuration?.error) return { label: "未找到", tone: "neutral" };
  if (row.source === "discovered") return { label: "本机发现", tone: "ok" };
  if (row.source === "custom") return { label: "自定义", tone: "neutral" };
  return undefined;
}

export function useAgentRows(
  service: AgentsService,
  toolPaths: object,
): readonly AgentRow[] {
  const settings = useStore(service.configuration);
  const builtins = service.listBuiltins();
  return useMemo(() => {
    const { activeAgentId } = settings;
    return [
      ...builtins.flatMap((adapter): AgentRow[] => {
        const agentId = adapter.id;
        const configuration = service.executableConfiguration(agentId);
        const row: AgentRow = {
          key: agentId,
          agentId,
          name: adapter.displayName,
          icon: adapter.icon,
          source: "builtin",
          command: service
            .buildLaunch(adapter, toolPaths, null)
            .command.join(" "),
          configuration,
          isSelected: activeAgentId === agentId,
        };
        const runtime = configuration?.runtime;
        if (!runtime) return [row];
        return (["acp", "sdk"] as const).map((mode) => ({
          ...row,
          key: `${agentId}:${mode}`,
          mode,
          name: `${adapter.displayName} · ${mode.toUpperCase()}`,
          configuration: service.executableConfiguration(agentId, mode),
          isSelected: row.isSelected && runtime.value === mode,
        }));
      }),
      ...settings.discoveredAgents.map((item): AgentRow => ({
        key: item.id,
        agentId: item.id,
        name: item.name,
        source: "discovered",
        command:
          item.exePath === undefined
            ? `${item.name.toLowerCase()} acp · ${item.path}`
            : `${item.exePath} acp`,
        isSelected: activeAgentId === item.id,
      })),
      ...settings.agents.map((item): AgentRow => ({
        key: item.id,
        agentId: item.id,
        name: item.name,
        source: "custom",
        command: item.command.join(" "),
        isSelected: activeAgentId === item.id,
      })),
    ];
  }, [builtins, service, settings, toolPaths]);
}
