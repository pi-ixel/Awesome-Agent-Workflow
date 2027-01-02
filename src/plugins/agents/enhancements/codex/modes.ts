export const CODEX_MODES = [
  {
    id: "default",
    name: "默认（改动前审批）",
    description: "读取不打扰，修改文件或需要写入的命令先审批",
  },
  {
    id: "auto-edit",
    name: "自动编辑",
    description: "工作区内直接改，要越出工作区时先询问",
  },
  {
    id: "full-auto",
    name: "全自动",
    description: "工作区内直接改且不询问，越出工作区的操作直接失败",
  },
  {
    id: "read-only",
    name: "只读",
    description: "只读沙箱，禁止写入与修改，也不申请放开",
  },
] as const;

export interface ModePolicy {
  readonly approvalPolicy: "on-request" | "never";
  readonly sandbox: "workspace-write" | "read-only";
  /** `turn/start` 的 `sandboxPolicy.type` 使用 camelCase（codex-rs SandboxPolicy）。 */
  readonly sandboxPolicyType: "workspaceWrite" | "readOnly";
}

/**
 * 审批由客户端按「每次询问 / 自动放行」应答，所以默认模式要让每次改动都发审批：
 * 只读沙箱下读取照常，改文件发 fileChange 审批，需要写入的命令申请提权。
 * 工作区可写沙箱下 codex 改工作区文件不会请求审批，「每次询问」就形同虚设。
 * 与 codex 原生一致，任何模式都不关沙箱：自动编辑即原生 Auto（工作区可写、按需申请），
 * 全自动即原生 full-auto（工作区可写、从不询问）。
 */
export function policyForMode(modeId: string): ModePolicy {
  switch (modeId) {
    case "read-only":
    case "plan":
      // 只读不给申请提权的机会：写入直接失败。
      return {
        approvalPolicy: "never",
        sandbox: "read-only",
        sandboxPolicyType: "readOnly",
      };
    case "auto-edit":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        sandboxPolicyType: "workspaceWrite",
      };
    case "full-auto":
      return {
        approvalPolicy: "never",
        sandbox: "workspace-write",
        sandboxPolicyType: "workspaceWrite",
      };
    default:
      return {
        approvalPolicy: "on-request",
        sandbox: "read-only",
        sandboxPolicyType: "readOnly",
      };
  }
}

const VALID_MODE_IDS: ReadonlySet<string> = new Set([
  ...CODEX_MODES.map((m) => m.id),
  "plan",
]);

export function isCodexMode(modeId: string): boolean {
  return VALID_MODE_IDS.has(modeId);
}

export function modesPayload(currentModeId: string) {
  return { currentModeId, availableModes: CODEX_MODES };
}
