import { asString } from "../../../shared/valueGuards.ts";

/** 旧 ACP 会话有时用 default 表示没有原生绑定，不能用它拼工作区接口路径。 */
export function nativeWorkspaceId(value: unknown) {
  const id = asString(value)?.trim();
  return id && id !== "default" ? id : null;
}
