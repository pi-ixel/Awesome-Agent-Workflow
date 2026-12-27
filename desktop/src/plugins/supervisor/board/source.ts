/**
 * 任务看板：可有可无。没装、晚一点才就绪或中途停用时，这里始终有一份能读的待办，
 * 别处不用管它在不在。看板的状态归看板，这里只读，要改就请它改。
 */
import { createStore } from "zustand/vanilla";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { AgentToolDefinition } from "../../host/types.ts";
import type { BoardTask, TaskBoardService } from "../../taskBoard/service.ts";
import type { TaskSupervisor } from "../../taskBoard/types.ts";

export type { BoardTask };

export function createBoardSource() {
  const tasks = createStore<readonly BoardTask[]>(() => []);
  let board: TaskBoardService | null = null;
  return {
    tasks: tasks as ReadonlySnapshot<readonly BoardTask[]>,
    find: (id: string | null): BoardTask | undefined =>
      id === null ? undefined : tasks.getState().find((task) => task.id === id),
    /** 关联了这个会话的待办叫什么。 */
    titlesOf: (session: {
      readonly workspacePath: string;
      readonly sessionId: string;
    }): readonly string[] =>
      tasks
        .getState()
        .filter((task) =>
          task.sessions.some(
            (link) =>
              link.sessionId === session.sessionId &&
              pathKey(link.workspacePath) === pathKey(session.workspacePath),
          ),
        )
        .map(({ title }) => title),
    /** 看板的工具并进 Supervisor 的一组。 */
    tools: (): readonly AgentToolDefinition[] => board?.tools.definitions ?? [],
    runTool: async (
      name: string,
      args: Readonly<Record<string, unknown>>,
    ): Promise<string> => {
      if (!board) throw new Error("任务看板没有打开");
      return board.tools.run(name, args);
    },
    openTask: (id: string) => board?.openTask(id),
    async link(
      taskId: string,
      session: Parameters<TaskBoardService["link"]>[1],
    ): Promise<void> {
      await board?.link(taskId, session, true);
    },
    async move(taskId: string, to: "doing" | "done"): Promise<void> {
      await board?.move(taskId, to);
    },
    attach(next: TaskBoardService, self: TaskSupervisor): () => void {
      board = next;
      const sync = () => tasks.setState(next.store.getState().tasks, true);
      const stop = next.store.subscribe(sync);
      sync();
      const detach = next.attachSupervisor(self);
      return () => {
        detach();
        stop();
        if (board !== next) return;
        board = null;
        tasks.setState([], true);
      };
    },
  };
}

export type BoardSource = ReturnType<typeof createBoardSource>;
