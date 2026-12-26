/** 会话这一轮做到哪一步，不打开会话也看得到。 */
import type { SessionDoing } from "../service.ts";
import { actionText, commandOf } from "../interactions/actionText.ts";
import type { SessionItem, ToolCallItem } from "./types.ts";
import { friendlyWorkflowTool } from "./ui/workflowToolLabel.ts";

const testing =
  /\b(?:test|tests|vitest|jest|mocha|pytest|playwright|ctest|junit)\b/i;
const looking =
  /^(?:\$?\w+\s*=\s*)?(?:Get-Content|Get-ChildItem|Select-String|Test-Path|cat|type|head|tail|less|sed -n|ls|dir|tree|find|fd|rg|grep|wc|pwd|git (?:status|log|diff|show|blame|branch|ls-files|rev-parse))\b/i;

/** 给旁观的人看的：在看还是在改、跑没跑测试，不写命令原文。 */
function stepText(item: ToolCallItem): string {
  const friendly = friendlyWorkflowTool(item)?.label;
  if (friendly) return friendly;
  const command = commandOf(item);
  if (command)
    return looking.test(command)
      ? "看代码"
      : testing.test(command)
        ? "跑测试"
        : "运行命令";
  return item.toolKind === "read" || item.toolKind === "search"
    ? "看代码"
    : actionText(item);
}

export function describeDoing(items: readonly SessionItem[]): SessionDoing {
  let said = "";
  let step = "";
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "user") {
      const since = Date.parse(item.createdAt);
      return { said, step, since: Number.isFinite(since) ? since : null };
    }
    if (item.kind === "assistant" && !said)
      said = item.text.trim().split("\n").at(-1)?.trim() ?? "";
    // 说过话之后又动了手的，写正在做的那一步；说完就没有别的动作的不写。
    if (item.kind === "tool" && !step && !said) step = stepText(item);
  }
  return { said, step, since: null };
}
