import type { AgentAdapter } from "../../agents/types.ts";
import type { RuntimeProvider } from "../service.ts";
import type { InlineChannel } from "./inlineEdit.ts";

export interface InlineTarget {
  readonly adapter: AgentAdapter;
  readonly runtimeId: string;
  readonly model: string;
  readonly effort?: string;
  /** 运行插件提供的不透明绑定，含工作树、账号与配置代次，不含凭据及源码。 */
  readonly binding: string;
}

/** 资格检查和预热不传递编辑器对象、启动命令、文件路径或源码。 */
export type InlineBinding = Omit<InlineTarget, "adapter"> & {
  readonly agentId: string;
};

export interface InlineQualification {
  /** 仅由运行插件针对已验证的具体版本、账号、模型与配置返回。 */
  readonly revision: string;
  readonly tools: "disabled";
  readonly mcp: "disabled";
  readonly writes: "denied";
  readonly context: "ephemeral";
  readonly cancellation: "isolated-connection" | "request-only";
  readonly output: "verbatim";
  readonly prewarm: "connection-only";
  readonly background: "reserved";
  readonly efforts?: readonly string[];
}

export interface InlineProvider {
  /** 只查本地资格，不启动程序。配置变化、能力未知时不得复用旧资格。 */
  qualify(target: InlineBinding): InlineQualification | undefined;
  /** 仅建立后台通道，无源码、无推理。信号生效时只能取消该通道。 */
  prepare(
    target: InlineBinding,
    revision: string,
    signal: AbortSignal,
  ): Promise<InlineChannel>;
}

const unavailable = {
  runtime: "此运行方式当前不可用。",
  unsupported: "此 Agent 暂未适配行内修改。",
  unverified: "尚未验证当前通道的只读与取消隔离能力。",
  target: "请选择已验证的模型与账号。",
  permissions: "无法确保禁用工具、外部 MCP 和文件写入。",
  isolation: "无法确保独立取消或隔离临时会话。",
  prewarm: "无法确保仅预热连接并保留主聊天容量。",
  verbatim: "无法确保保留替换文本的首尾空白。",
  effort: "此模型不支持所选思考强度。",
};

export interface InlineCapabilities {
  readonly agentId: string;
  readonly runtimeId?: string;
  readonly requiresIsolatedConnection: boolean;
  readonly available: boolean;
  readonly efforts: readonly string[];
  readonly reason?: keyof typeof unavailable;
  readonly message?: string;
}

interface Inspection {
  readonly capabilities: InlineCapabilities;
  readonly qualified?: {
    readonly owner: RuntimeProvider;
    readonly channel: InlineProvider;
    readonly target: InlineBinding;
    readonly revision: string;
  };
}

function validEfforts(levels: unknown): levels is readonly string[] {
  return (
    Array.isArray(levels) &&
    levels.every((level: unknown) => typeof level === "string" && level.trim())
  );
}

/** 可在没有会话、尚未选择模型时查看限制。只有完整绑定和独立证明能放行。 */
export function inspectInline(
  resolve: (agentId: string) => RuntimeProvider | undefined,
  input: InlineTarget | Pick<InlineTarget, "adapter">,
): Inspection {
  const { adapter } = input;
  const agentId = adapter.id;
  const target = "runtimeId" in input ? input : undefined;
  let runtimeId = target?.runtimeId;
  function scope() {
    return {
      agentId,
      runtimeId,
      requiresIsolatedConnection:
        runtimeId === "acp" && adapter.cancellationGraceMs !== undefined,
    };
  }
  function reject(
    reason: keyof typeof unavailable,
    message = unavailable[reason],
  ) {
    return {
      capabilities: {
        ...scope(),
        available: false,
        efforts: [],
        reason,
        message,
      },
    };
  }

  try {
    const owner = resolve(agentId);
    if (!target) runtimeId = owner?.id;
    if (!owner || !runtimeId || owner.id !== runtimeId) return reject("runtime");
    const requirements =
      runtimeId === "acp" || runtimeId === "sdk"
        ? adapter.inlineEditRequirements?.[runtimeId]
        : undefined;
    if (!requirements) return reject("unsupported");
    const channel = owner.inlineEdit;
    if (!channel) return reject("unverified", requirements.unverified);
    if (!target?.model.trim() || !target.binding.trim()) return reject("target");
    const { binding, model, effort } = target;
    const identity = Object.freeze({
      agentId,
      runtimeId,
      binding,
      model,
      effort,
    });
    const proof = channel.qualify(identity);
    if (!proof?.revision?.trim()) return reject("unverified");
    if (
      proof.tools !== "disabled" ||
      proof.mcp !== "disabled" ||
      proof.writes !== "denied"
    )
      return reject("permissions");
    if (
      proof.context !== "ephemeral" ||
      (proof.cancellation !== "isolated-connection" &&
        (scope().requiresIsolatedConnection ||
          proof.cancellation !== "request-only"))
    )
      return reject("isolation");
    if (proof.background !== "reserved" || proof.prewarm !== "connection-only")
      return reject("prewarm");
    if (proof.output !== "verbatim") return reject("verbatim");
    const efforts =
      requirements.effort === "verified" ? (proof.efforts ?? []) : [];
    if (
      !validEfforts(efforts) ||
      (effort !== undefined && !efforts.includes(effort))
    )
      return reject("effort");
    return {
      capabilities: { ...scope(), available: true, efforts: [...efforts] },
      qualified: { owner, channel, target: identity, revision: proof.revision },
    };
  } catch {
    // 注册冲突、缺失或读取失败都不放行，不透传可能含有账号信息的异常。
    return reject("unverified");
  }
}
