/**
 * 对外的、找不回来的操作：审批设成自动放行时，它和它开的会话也要停下来等用户点一下。
 * 用户在这件事里说过要做的、账本里允许过的，不再拦。
 */
interface Stop {
  readonly command: RegExp;
  /** 用户说过这些，就是他要做的。 */
  readonly said: RegExp;
}

const git = String.raw`\bgit(?:\.exe)?(?:\s+-[cC]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+`;
const stops: readonly Stop[] = [
  {
    command: new RegExp(`${git}push\\b(?![^;&|\\n]*--dry-run)`, "i"),
    said: /推送|推到|推上去|push|合入/i,
  },
  {
    command:
      /\bgh(?:\.exe)?\s+(?:pr\s+(?:create|merge|close|comment|review)|release\s+(?:create|delete|upload)|issue\s+(?:create|close|comment)|repo\s+delete)\b/i,
    said: /\bPR\b|合入|合并|issue|提单|评论|release/i,
  },
  {
    command:
      /\b(?:npm|pnpm|yarn|cargo)(?:\.cmd|\.exe)?\s+publish\b(?![^;&|\n]*--dry-run)|\btwine\s+upload\b|\bdocker\s+push\b/i,
    said: /发布|发包|上传|publish/i,
  },
  {
    // 会冲掉还没提交的改动，里面可能有用户自己的。
    command: new RegExp(
      `${git}(?:reset\\s+[^;&|\\n]*--hard|clean\\s+[^;&|\\n]*-\\w*f|stash\\s+(?:drop|clear)|branch\\s+[^;&|\\n]*-D\\b)`,
    ),
    said: /丢掉|丢弃|撤掉|撤回|撤销|还原|退回|回退|回滚|清掉|清理|删/,
  },
];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 参数里写着的命令；有的 Agent 把它拆成几段。 */
export function commandsIn({
  rawInput,
}: Readonly<Record<string, unknown>>): readonly string[] {
  const input = isRecord(rawInput) ? rawInput : {};
  return [input.command, input.cmd, input.script]
    .map((value) => (Array.isArray(value) ? value.join(" ") : value))
    .filter(
      (value): value is string => typeof value === "string" && value !== "",
    );
}

/** 要运行的命令；各 Agent 放的地方不一样，标题里多半也有。 */
export function commandOf(call: Readonly<Record<string, unknown>>): string {
  const { title } = call;
  return [
    ...(typeof title === "string" ? [title] : []),
    ...commandsIn(call),
  ].join("\n");
}

/** 「先不推送」不算让它推送。 */
const denied = /(?:不|别|勿|未|没)[^，。；、\s]{0,8}/g;

export function mustStop(command: string, said: string): boolean {
  const wanted = said.replace(denied, "");
  return stops.some(
    (stop) => stop.command.test(command) && !stop.said.test(wanted),
  );
}
