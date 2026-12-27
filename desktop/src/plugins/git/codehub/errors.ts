const messages = {
  missing: "未检测到 CodeHub CLI（codehub-cli）。",
  launch: "无法启动 codehub-cli，请检查安装是否完整、当前账号是否有执行权限。",
  version: "当前 codehub-cli 不支持所需的命令或参数，请更新后重试。",
  auth: "CodeHub 未授权或登录已过期，请重新登录 CodeAgent 后重试。",
  permission: "当前账号无权执行此操作，请确认 CodeHub 项目权限。",
  network: "无法连接 CodeHub，请检查内网连接后重试。",
  timeout: "CodeHub 请求超时，请检查内网连接后重试。",
  unknown: "CodeHub 请求失败，请稍后重试。",
};

export type CodehubErrorKind = keyof typeof messages;

export class CodehubError extends Error {
  readonly kind: CodehubErrorKind;

  constructor(kind: CodehubErrorKind) {
    super(messages[kind]);
    this.name = "CodehubError";
    this.kind = kind;
  }
}

// CLI 输出可能含令牌、请求正文和内部地址，仅用于识别错误，不回显原文。
export function codehubFailure(diagnostic: string, code?: number) {
  const text = diagnostic.slice(0, 4096).replace(/[_-]+/g, " ");
  const status =
    code && code >= 400 && code < 600
      ? code
      : Number(
          /(?:^|\b(?:http(?:\/[\d.]+)?|status(?: ?code)?|code)["': =]+)(401|403|408|504)\b/im.exec(
            text,
          )?.[1],
        );
  if (
    status === 401 ||
    /unauthorized|unauthenticated|not (?:logged in|authenticated)|authentication (?:failed|required)|login required/i.test(
      text,
    ) ||
    /(?:expired|invalid|missing) token|token (?:is )?(?:invalid|expired|required)/i.test(
      text,
    ) ||
    /\bsession (?:has |is )?expired\b|\bcodehub cli auth login\b/i.test(text) ||
    /未授权|未登录|请先登录|认证失败|(?:登录|会话|令牌|凭证|token).{0,10}(?:失效|过期|无效)/i.test(
      text,
    )
  )
    return new CodehubError("auth");
  if (
    status === 403 ||
    /forbidden|permission denied|access denied|无权|权限不足|禁止访问/i.test(
      text,
    )
  )
    return new CodehubError("permission");
  if (status === 408 || status === 504 || /timed? ?out|超时/i.test(text))
    return new CodehubError("timeout");
  if (
    /(?:unknown|unrecognized|unsupported) (?:command|option|flag|argument)/i.test(
      text,
    ) ||
    /(?:未知|不支持)的?(?:命令|选项|参数)|版本过低/.test(text)
  )
    return new CodehubError("version");
  if (
    /ECONN(?:REFUSED|RESET)|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI AGAIN/i.test(
      text,
    ) ||
    /fetch failed|network (?:error|is unreachable)|网络(?:错误|异常|不可达)|无法连接|连接失败/i.test(
      text,
    )
  )
    return new CodehubError("network");
  return new CodehubError("unknown");
}
