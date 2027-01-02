import type { RuntimeMcpEntry } from "../../../contracts/mcp/runtime.ts";

export const connection = {
  connected: "已连接",
  disabled: "已禁用",
  login: "等待登录",
  failed: "连接异常",
  unknown: "未确认连接",
};

export const ownership = {
  managed: "AAW 托管",
  native: "原生",
  reused: "复用原生",
  conflict: "归属冲突",
  elsewhere: "仅其他项目启用",
};

export function serviceSummary(item: RuntimeMcpEntry) {
  if (item.ownership === "elsewhere") return ownership.elsewhere;
  if (item.ownership === "conflict") return ownership.conflict;
  if (item.pendingReload) return "待重载";
  if (item.configuration === "disabled") return "已停用";
  return connection[item.connection];
}
