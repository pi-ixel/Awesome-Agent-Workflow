/** 每个工具由谁来做：按名字分给事项、会话、看板、定时任务和账本。 */
import type { WorkflowOption } from "../../workflow/types.ts";
import { workflowsText, type createAskTools } from "./askTools.ts";
import { readGuide } from "./content.ts";
import { isLedgerTool, type createLedgerTools } from "./ledgerTools.ts";
import type { createMatterTools } from "./matterTools.ts";
import { isScheduleTool, type createScheduleTools } from "./scheduleTools.ts";
import type { createSessionTools } from "./sessionTools.ts";
import type { ToolRunner } from "./toolset.ts";

export function createToolRunner(owners: {
  readonly matters: ReturnType<typeof createMatterTools>;
  readonly sessions: ReturnType<typeof createSessionTools>;
  readonly asks: ReturnType<typeof createAskTools>;
  readonly ledger: ReturnType<typeof createLedgerTools>;
  readonly schedules: ReturnType<typeof createScheduleTools>;
  readonly board: (
    name: string,
    args: Parameters<ToolRunner>[1],
  ) => Promise<string>;
  readonly workflows: () => readonly WorkflowOption[];
  readonly settings: () => Parameters<typeof readGuide>[1];
}): ToolRunner {
  return async (name, args, caller, started) => {
    if (isLedgerTool(name)) return owners.ledger(name, args, caller);
    if (isScheduleTool(name)) return owners.schedules(name, args);
    if (name.startsWith("matter_") || name.startsWith("work_"))
      return owners.matters(name, args, caller, started?.id);
    if (name.startsWith("board_")) return owners.board(name, args);
    switch (name) {
      case "session_find":
        return owners.sessions.find(args);
      case "session_read":
        return owners.sessions.read(args);
      case "session_ask":
        return owners.asks.ask(args, caller);
      case "session_ask_result":
        return owners.asks.result(args);
      case "workflow_list":
        return workflowsText(owners.workflows());
      case "guide_read":
        return readGuide(
          typeof args.id === "string" ? args.id.trim() : "",
          owners.settings(),
        );
      default:
        throw new Error(`未知工具：${name}`);
    }
  };
}
