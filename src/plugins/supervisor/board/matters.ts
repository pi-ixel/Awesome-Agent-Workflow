/** 待办和事项之间的来去：待办交过来谈，事项做到哪了带回待办。 */
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import type { TaskMatter } from "../../taskBoard/types.ts";
import { newMatterId } from "../matters/actions.ts";
import {
  isOpen,
  statusText,
  type Matter,
  type WorkSession,
} from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import type { Threads } from "../threads/threads.ts";
import type { BoardSource, BoardTask } from "./source.ts";

/** 待办的内容，只说给 Supervisor 听。 */
const handOverNote = ({ title, notes, project, sessions }: BoardTask) =>
  [
    "用户刚从看板把这条待办交给你，已经记成事项，还没有完成标准和安排。",
    `待办：${title}\n备注：${notes.trim() || "（无）"}\n项目：${project ?? "没有写"}\n关联的会话：${sessions.map((session) => `${session.title}（${session.sessionId}）`).join("、") || "没有"}`,
    "先找相关的会话弄清情况，再用 matter_update 写上完成标准和安排，把目标、安排和拿不准的说给用户听，问要不要开始。",
  ].join("\n\n");

export function createTaskMatters(deps: {
  readonly board: Pick<BoardSource, "find" | "link" | "move">;
  readonly matters: Pick<MatterStore, "store" | "create">;
  readonly threads: Pick<Threads, "ensure" | "say">;
  readonly openMatter: (id: string) => void;
  readonly openThread: (threadId: string) => void;
}) {
  const { board, matters, threads } = deps;
  const items = () => matters.store.getState().items;
  const view = createSnapshotView(matters.store, ({ items: all }) => {
    const result: Record<string, TaskMatter> = {};
    for (const matter of all) {
      const { taskId } = matter;
      // 一条待办上有几件时，看没结束的那件。
      if (!taskId || (result[taskId] && !isOpen(matter))) continue;
      if (result[taskId]?.isOpen) continue;
      result[taskId] = {
        id: matter.id,
        label: statusText(matter),
        isOpen: isOpen(matter),
      };
    }
    return result;
  });
  const move = (matter: Matter, to: "doing" | "done") => {
    const task = board.find(matter.taskId);
    if (task && task.column !== to)
      void board.move(task.id, to).catch(() => {});
  };
  /** 待办上还有别的没结束的事项时不动它。 */
  const isShared = (matter: Matter) =>
    items().some(
      (other) =>
        other.id !== matter.id &&
        other.taskId === matter.taskId &&
        isOpen(other),
    );

  return {
    /** 按待办 ID 索引，给看板显示。 */
    linked: view.snapshot,
    started: (matter: Matter) => move(matter, "doing"),
    completed(matter: Matter) {
      if (!isShared(matter)) move(matter, "done");
    },
    /** 派出去的会话也挂到待办上。 */
    dispatched(matter: Matter, session: WorkSession) {
      const task = board.find(matter.taskId);
      if (!task) return;
      const { workspacePath, agentKey, sessionId, title } = session;
      void board
        .link(task.id, { workspacePath, agentKey, sessionId, title })
        .catch(() => {});
    },
    /** 把待办交给它：先记成在商量的事项，到事项自己的对话里谈。 */
    handOver: async (taskId: string): Promise<void> => {
      const task = board.find(taskId);
      if (!task) throw new Error("任务已删除");
      const current = items().find(
        (matter) => matter.taskId === taskId && isOpen(matter),
      );
      if (current) return deps.openMatter(current.id);
      const at = Date.now();
      const matter: Matter = {
        id: newMatterId(),
        title: task.title,
        goal: task.notes.trim() || task.title,
        criteria: [],
        decisions: [],
        sources: [],
        unsure: [],
        works: [],
        origin: { kind: "task", text: `看板待办：${task.title}` },
        taskId,
        ...(task.project ? { project: task.project } : {}),
        result: "",
        changes: [],
        trace: [{ at, by: "user", text: "从看板交给 Supervisor" }],
        next: 1,
        createdAt: at,
        updatedAt: at,
      };
      await threads.ensure(matter.id, matter.title);
      await matters.create(matter);
      deps.openThread(matter.id);
      const said = `看板待办「${task.title}」交给你`;
      await threads.say(matter.id, {
        visible: said,
        folded: handOverNote(task),
        trigger: { kind: "user", text: said },
      });
    },
    dispose: () => view.dispose(),
  };
}

export type TaskMatters = ReturnType<typeof createTaskMatters>;
