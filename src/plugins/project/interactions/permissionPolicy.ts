/**
 * 审批默认模式的应答策略（ui 层纯函数）：
 *
 * 设置里的「审批默认模式」（settingsStore 的 ApprovalMode）决定
 * realRuntime 对 `session/request_permission` 反向请求的默认应答——
 * - ask（手动）：交人工弹窗（返回 null，由调用方走 offerPermission）；
 * - auto-allow（自动放行）：按 allow_once → allow_always 的 kind 白名单
 *   顺序选第一个可放行选项，自动应答 selected。
 *   （「自动拒绝」选项已下线：误触后所有工具调用被拒，弊大于利。）
 *
 * 安全默认：kind 白名单匹配不到（比如 agent 只给了未知语义的选项）一律
 * 返回 null 回退人工弹窗——绝不静默取消，更不会把未知选项当成放行。
 *
 * 注意区分双概念：设置里这项是「客户端对审批请求的默认应答策略」；会话
 * 内审批徽标显示的 manual / auto / bypass 是 chrys 侧的会话模式，两者
 * 相互独立（设置页 hint 已说明）。
 */
import type {
  PermissionOption,
  PermissionOptionKind,
} from "../../agentRuntime/types.ts";
import type { RequestPermissionOutcome } from "../../../contracts/agent/session.ts";
import type { ApprovalMode } from "../types.ts";

/** 不经人直接拒绝（只读副本用）；Agent 没给拒绝选项时按取消处理。 */
export function rejectPermission(
  options: readonly PermissionOption[],
): RequestPermissionOutcome {
  const option = options.find(
    ({ kind }) => kind === "reject_once" || kind === "reject_always",
  );
  return option
    ? { outcome: "selected", optionId: option.optionId }
    : { outcome: "cancelled" };
}

/** 只放行这一次；Agent 没给这个选项时返回 null，交人工弹窗。 */
export function allowPermissionOnce(
  options: readonly PermissionOption[],
): RequestPermissionOutcome | null {
  const option = options.find(({ kind }) => kind === "allow_once");
  return option ? { outcome: "selected", optionId: option.optionId } : null;
}

/** 各模式自动应答时依次尝试的选项 kind 白名单。 */
const AUTO_KINDS: Readonly<
  Record<Exclude<ApprovalMode, "ask">, readonly PermissionOptionKind[]>
> = {
  "auto-allow": ["allow_once", "allow_always"],
};

/**
 * 按审批默认模式计算自动应答；返回 null 表示交人工弹窗。
 * 选项匹配只在 kind 白名单内进行（同 kind 取先到者），白名单全落空时
 * 回退弹窗（安全默认）。
 */
export function resolveAutoPermission(
  mode: ApprovalMode,
  options: readonly PermissionOption[],
  tool?: Readonly<Record<string, unknown>>,
): RequestPermissionOutcome | null {
  if (mode === "ask") {
    return null;
  }
  if (tool && "sdkPermission" in tool) {
    const p = tool.sdkPermission;
    if (
      !p ||
      typeof p !== "object" ||
      ("requiresConfirmation" in p && p.requiresConfirmation !== false) ||
      !("operation" in p) ||
      typeof p.operation !== "string" ||
      ![
        "read",
        "edit",
        "write",
        "bash",
        "glob",
        "grep",
        "list",
        "webfetch",
        "websearch",
        "task",
        "mcp__plugin_aaw_session__list",
        "mcp__plugin_aaw_session__call",
      ].includes(p.operation.trim().toLowerCase()) ||
      !("sessionId" in p) ||
      typeof p.sessionId !== "string" ||
      !p.sessionId.trim() ||
      !("requestId" in p) ||
      typeof p.requestId !== "string" ||
      !p.requestId.trim() ||
      // permission.asked 的 tool 是可选字段。回复以当前会话的请求 ID 为准。
      ("callId" in p &&
        p.callId !== undefined &&
        (typeof p.callId !== "string" || !p.callId.trim())) ||
      !("targets" in p) ||
      !Array.isArray(p.targets) ||
      !p.targets.length ||
      !p.targets.every(
        (v: unknown) => typeof v === "string" && !!v.trim() && v.trim() !== "*",
      )
    )
      return null;
    const once = options.find((o) => o.kind === "allow_once");
    return once ? { outcome: "selected", optionId: once.optionId } : null;
  }
  for (const kind of AUTO_KINDS[mode]) {
    const hit = options.find((option) => option.kind === kind);
    if (hit !== undefined) {
      return { outcome: "selected", optionId: hit.optionId };
    }
  }
  return null;
}
