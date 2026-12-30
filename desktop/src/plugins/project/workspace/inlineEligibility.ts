import { pathKey } from "../../../shared/panelPaths.ts";
import type {
  InlineCapabilities,
  InlineEdit,
} from "../../agentRuntime/service.ts";
import type { AgentsService } from "../../agents/service.ts";
import { knownWorkspacePaths } from "./knownPaths.ts";
import type { WorkspaceSnapshot } from "./types.ts";

/** 仅用于展示通道限制。没有账号和模型绑定时，这个结果不能授权发送。 */
export interface ProjectInlineEligibility {
  readonly channel?: {
    readonly agentId: string;
    readonly displayName: string;
    readonly runtimeId?: string;
  };
  readonly reason:
    | "project"
    | "agent"
    | NonNullable<InlineCapabilities["reason"]>;
  readonly message: string;
}

export function createInlineInspection(
  agents: Pick<AgentsService, "selectedId" | "resolve">,
  inlineEdit: Pick<InlineEdit, "capabilities">,
) {
  return (
    workspace: WorkspaceSnapshot | undefined,
    project: string,
    agentId?: string,
  ): ProjectInlineEligibility => {
    const key = pathKey(project);
    if (
      !key ||
      !workspace ||
      !knownWorkspacePaths(workspace).some((path) => pathKey(path) === key)
    ) {
      return { reason: "project", message: "当前项目已不可用。" };
    }
    try {
      // 显式选择仅对本次查询生效。原 Agent 失效时不改用聊天默认项。
      const id = agentId === undefined ? agents.selectedId : agentId;
      const adapter = id && agents.resolve(id);
      if (!adapter || adapter.id !== id)
        return { reason: "agent", message: "所选 Agent 已不可用。" };

      const status = inlineEdit.capabilities({ adapter });
      if (
        status.agentId === id &&
        !status.available &&
        status.reason &&
        status.message
      ) {
        return {
          channel: {
            agentId: id,
            displayName: adapter.displayName,
            runtimeId: status.runtimeId,
          },
          reason: status.reason,
          message: status.message,
        };
      }
    } catch {
      // 不透传可能含有启动命令或账号信息的配置错误。
    }
    return {
      reason: "unverified",
      message: "无法核验当前通道的行内修改能力。",
    };
  };
}
