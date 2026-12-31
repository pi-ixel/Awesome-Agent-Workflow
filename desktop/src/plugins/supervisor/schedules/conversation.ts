/** 定时任务的每次运行各开一段对话：到点说一句，等它写出结果；之后能打开接着聊。 */
import { pathKey } from "../../../shared/panelPaths.ts";
import type { TaskRun } from "../../scheduledTasks/service.ts";
import type { WorkSession } from "../matters/model.ts";
import type { Threads, TurnLimit } from "../threads/threads.ts";
import type { RunConversation } from "./executor.ts";

const limit: TurnLimit = { quietMs: 10 * 60_000, totalMs: 60 * 60_000 };

export const runThread = (runId: string) =>
  // 目录名最长 80，留几位给换过目录后的序号。
  `run-${runId.replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(0, 76);
export const isRunThread = (threadId: string) => threadId.startsWith("run-");

export function createRunConversations(deps: {
  readonly threads: Pick<Threads, "get" | "ensure" | "ask" | "adopt">;
  /** 事项、对话和工作目录都准备好了；插件停用时抛出。 */
  readonly ready: () => Promise<void>;
  readonly home: () => string | null;
  readonly agentId: (threadId: string) => string;
  readonly agentIdOf: (agentKey: string) => string | undefined;
  readonly taskName: (taskId: string) => string | undefined;
  readonly openThread: (threadId: string) => void;
  /** 旧版的结果在普通项目会话里。 */
  readonly openSession: (
    session: Pick<WorkSession, "workspacePath" | "agentKey" | "sessionId">,
  ) => Promise<void>;
}) {
  const { threads } = deps;
  const run: RunConversation = async (request) => {
    // 应用一打开就会补跑错过的，这时工作目录和对话可能还没准备好。
    await deps.ready();
    const threadId = runThread(request.runId);
    await threads.ensure(threadId, request.title, undefined, request.botId);
    const turn = await threads.ask(
      threadId,
      {
        visible: request.text,
        folded: request.note,
        trigger: { kind: "schedule", text: request.title, id: request.runId },
      },
      limit,
      (target) =>
        request.onOpened({ ...target, agentId: deps.agentId(threadId) }),
    );
    if (turn.outcome !== "completed")
      throw new Error(
        turn.error || (turn.outcome === "cancelled" ? "被停下了" : "没有做完"),
      );
    if (!turn.reply) throw new Error("没有写出结果");
    return turn.reply;
  };
  const open = async ({ id, taskId, session, at }: TaskRun) => {
    const threadId = runThread(id);
    if (!threads.get(threadId)) {
      if (!session) throw new Error("这次运行没有留下对话");
      const home = deps.home();
      if (!home || pathKey(session.workspacePath) !== pathKey(home))
        return deps.openSession(session);
      await threads.adopt(threadId, deps.taskName(taskId) ?? "定时任务", {
        agentId: deps.agentIdOf(session.agentKey) ?? deps.agentId(threadId),
        agentKey: session.agentKey,
        sessionId: session.sessionId,
        at,
        reason: "",
        hasTalked: true,
      });
    }
    deps.openThread(threadId);
  };
  return { run, open };
}
