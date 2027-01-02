/**
 * 哪些命令只是看。负责审查的会话在想怎么查、按设计看的时候只放行这些；
 * Bot 停用「运行命令」之后，也按这里判断有没有越界。认不出来的一律当成会动手。
 */
import { commandsIn } from "../agent/stops.ts";

type Call = Readonly<Record<string, unknown>>;

const lookingKinds: ReadonlySet<unknown> = new Set([
  "read",
  "search",
  "fetch",
  "think",
]);
const handsOnKinds: ReadonlySet<unknown> = new Set([
  "edit",
  "delete",
  "move",
  "execute",
]);

/** 有的 Agent 把命令包在 shell 里交来。 */
const shellWrap =
  /^\s*"?(?:[^"\s]*[\\/])?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?"?\s+(?:-(?!command\b|c\b|lc\b)\w+(?:\s+bypass)?\s+)*(?:-command|-lc|-c|\/c)\s+/i;
const lookers =
  /^(?:cd|ls|dir|cat|type|head|tail|grep|rg|findstr|wc|pwd|echo|stat|nl|diff|md5sum|sha256sum|get-content|get-childitem|get-location|get-item|select-string|select-object|measure-object|find|cut|tr|jq|du|df|which|where|true|git(?:\s+(?:--no-pager|-C\s+\S+))*\s+(?:status|log|diff|show|blame|ls-files|ls-tree|rev-parse|cat-file|describe|check-ignore|grep|stash\s+(?:list|show)))(?:\s|$)/i;
/** 只有不带别的参数时才是看。 */
const plainLookers =
  /^(?:sort(?:\s+-(?!o)[a-z]+)*|uniq(?:\s+-[a-z]+)*|git(?:\s+(?:--no-pager|-C\s+\S+))*\s+(?:branch(?:\s+(?:-[arv]+|--all|--list|--show-current))*|remote(?:\s+-v)?|tag(?:\s+(?:-l|--list))?|reflog))$/i;
/** 按行号截取一段，如 sed -n '1,20p'。 */
const sedLines = /\bsed\s+-n\s+(["']?)\d+(?:,(?:\d+|\$))?p\1(?=\s|$)/g;
/** 看的命令带上这些，也会写文件或跑别的程序。 */
const doing =
  /\s(?:-exec(?:dir)?|-ok(?:dir)?|-delete|-fprint\w*|-fls|--output|--ext-diff|--textconv|--pre|--open-files-in-pager|-O)(?:[\s=]|$)/;

export function isLooking(command: string): boolean {
  let text = command.trim();
  if (shellWrap.test(text)) {
    text = text.replace(shellWrap, "").trim();
    const quoted = /^(["'])([\s\S]*)\1$/.exec(text);
    if (quoted) text = quoted[2]!;
  }
  text = text.replace(sedLines, "head");
  let isClear = true;
  // 引号里的竖线、分号不是分隔；引号里还能跑命令，或分不清引号到哪的，不算。
  const bare = text
    .replace(/"[^"]*"|'[^']*'/g, (part) => {
      if (/\\["']$/.test(part) || (part[0] === '"' && /`|\$\(/.test(part)))
        isClear = false;
      return "Q";
    })
    .replace(/\s*\d?>\s*(?:\/dev\/null|\$null|nul\b|&\d)/gi, " ")
    .replaceAll("&&", ";");
  if (!isClear || !bare || /["'`<>(){}&]/.test(bare)) return false;
  return bare
    .split(/\|\||[;|\r\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .every(
      (part) =>
        plainLookers.test(part) || (lookers.test(part) && !doing.test(part)),
    );
}

/** 请求批准的这一次调用要不要拒绝；说不清是什么的也拒绝。 */
export function mustRefuse(calls: readonly Call[]): boolean {
  const kinds = calls.map(({ kind }) => kind);
  const commands = calls.flatMap(commandsIn);
  if (commands.length) return !commands.every(isLooking);
  return (
    kinds.some((kind) => handsOnKinds.has(kind)) ||
    !kinds.some((kind) => lookingKinds.has(kind))
  );
}

/** 不请求批准就动手的，看到了就停下它；命令还没写全的等写全再看。 */
export function isActing({
  kind,
  status,
  rawInput,
}: {
  readonly kind?: unknown;
  readonly status?: unknown;
  readonly rawInput?: unknown;
}): boolean {
  if (!handsOnKinds.has(kind)) return false;
  if (kind !== "execute") return true;
  const commands = commandsIn({ rawInput });
  return commands.length
    ? !commands.every(isLooking)
    : status === "in_progress" || status === "completed";
}
