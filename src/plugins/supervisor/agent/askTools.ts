/** 向旧会话的副本提问、看工作流这几个小工具。 */
import type { WorkflowOption } from "../../workflow/types.ts";
import type { MatterStore } from "../matters/store.ts";
import type { Consultant } from "../sessions/consult.ts";
import { toRef, type SessionFinder } from "../sessions/finder.ts";
import { text, type Caller, type ToolArgs } from "./caller.ts";

/** 一次工具调用最多等 50 秒，留出余量。 */
const askWaitMs = 30_000;

export function createAskTools(deps: {
  readonly finder: Pick<SessionFinder, "get">;
  readonly consultant: Pick<Consultant, "ask" | "wait">;
  readonly matters: Pick<MatterStore, "find">;
}) {
  return {
    async ask(args: ToolArgs, caller: Caller): Promise<string> {
      const sessionId = text(args.sessionId);
      const found = await deps.finder.get(sessionId);
      if (!found)
        throw new Error(
          `没有找到会话 ${sessionId}，请用 session_find 重新查找`,
        );
      const matterId = text(args.matterId) || caller.matterId;
      if (matterId && !(await deps.matters.find(matterId)))
        throw new Error(`没有这个事项：${matterId}`);
      const id = deps.consultant.ask({
        session: toRef(found),
        question: text(args.question),
        by: "supervisor",
        matterId,
      });
      return `已向「${found.title}」的副本提问，用 session_ask_result 取回答。\n提问 ID：${id}`;
    },
    async result(args: ToolArgs): Promise<string> {
      const asked = await deps.consultant.wait(text(args.id), askWaitMs);
      if (!asked) throw new Error(`没有找到这次提问：${text(args.id)}`);
      if (asked.status === "asking")
        return "还在回答，过一会儿再用 session_ask_result 取。";
      if (asked.status === "failed")
        return `没有得到回答：${asked.note}。会话记录里也没有找到相关内容。`;
      return [
        asked.source === "record"
          ? `没能直接问到（${asked.note}），以下来自会话记录：`
          : `「${asked.session.title}」的回答：`,
        asked.answer,
        "",
        `这是它当时知道的情况，不一定还对。要带给执行会话时，把提问 ID ${asked.id} 写进那一项的 references，不用抄进 task。`,
      ].join("\n");
    },
  };
}

export const workflowsText = (options: readonly WorkflowOption[]) =>
  options.length
    ? `可以用的工作流：\n${options
        .map((option) =>
          [
            `- [${option.workflowId}/${option.entry}] ${option.name}`,
            option.description,
          ]
            .filter(Boolean)
            .join("\n  "),
        )
        .join("\n")}`
    : "现在没有可用的工作流，用会话来做。";
