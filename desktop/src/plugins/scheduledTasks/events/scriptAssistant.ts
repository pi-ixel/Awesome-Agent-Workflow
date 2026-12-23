/**
 * 让 AI 写监听脚本：在草稿目录里开一段普通会话，用 Agent 自己的工具写、真实运行、自己修。
 *
 * AI 只碰草稿。每轮结束把草稿收进任务并停用，正在运行的脚本要用户重新启用才会换。
 */
import { createStore } from "zustand/vanilla";
import type { TaskTriggersHost } from "../../../contracts/taskTriggers/types.ts";
import { pluginMessage } from "../../../shared/messageDisplay.ts";
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import type { Scheduler } from "../scheduler/state.ts";

export const scriptGuide = [
  "你在为 AAW 编写一个监听脚本：发现用户关心的事，就输出一行，AAW 收到后启动另一个 Agent 去处理。你只负责发现，不负责处理。",
  "",
  "- 只写当前目录的 listen.ps1，用 Windows PowerShell 5.1 的语法。",
  "- 第一行写运行方式：`# minutes: 5` 表示每 5 分钟运行一次、查完就退出（1 到 1440）；来源会主动推送时写 `# minutes: 0`，脚本一直运行。能等通知就不要反复查；需要反复查的写成定时运行，不要自己循环。",
  "- 定时运行时照常输出当前全部符合条件的，AAW 会跳过启用前已有的和处理过的；一直运行时输出一行就会触发一次，启动时已有的不要输出。",
  "- 每件事输出一行 JSON：id（同一件事永远相同）、title（给人看的一句话）、data（处理时要用的内容）。用 ConvertTo-Json -Compress -Depth 5。标准输出不要写别的。",
  "- 筛选写在脚本里。不用记哪些处理过，AAW 按 id 去重。",
  "- 出错就 throw，不要吞掉，也不要当成没有新内容。",
  "- 需要登录时用本机已经登录的工具，不把账号和密钥写进脚本。",
  "- 写完真实运行一次，看输出对不对；一直运行的只跑几秒。有问题自己修好再结束。",
  "- 只有用户才知道的信息（哪个群、哪个仓库）缺了就问，其余自己定。",
  "- 最后用一两句话告诉用户：多久查一次、按什么判断、刚才读到了什么。不用贴脚本，用户在旁边看得到。启用由用户来做。",
].join("\n");

/** 脚本开头写的运行间隔；没写时沿用原来的。 */
export function minutesIn(script: string, fallback: number): number {
  const match = /^\s*#\s*minutes:\s*(\d+)\s*$/im.exec(script.split("\n").slice(0, 5).join("\n"));
  const minutes = Number(match?.[1] ?? fallback);
  return minutes >= 0 && minutes <= 1440 ? minutes : fallback;
}

type Target = SessionTarget & { readonly sessionId: string };

export interface AssistantState {
  /** 当前这段编写会话，还没建立好时没有 target；同时只留一段，不长期占着连接。 */
  readonly session: { readonly taskId: string; readonly target?: Target } | null;
  /** 正在写哪个任务的脚本。 */
  readonly writing: string | null;
  /** 写到一半在等用户授权或回答。 */
  readonly isWaiting: boolean;
  readonly error: string;
}

export function createScriptAssistant(deps: {
  readonly host: Pick<TaskTriggersHost, "draft">;
  readonly project: ProjectService;
  readonly scheduler: Pick<Scheduler, "store" | "save">;
}) {
  const { host, project, scheduler } = deps;
  const store = createStore<AssistantState>(() => ({ session: null, writing: null, isWaiting: false, error: "" }));
  let release = () => {};
  let isGuided = false;
  let opening: Promise<unknown> = Promise.resolve();

  const scriptOf = (id: string) => {
    const task = scheduler.store.getState().tasks.find((item) => item.id === id && !item.deleted);
    return task?.schedule.kind === "script" ? { task, trigger: task.schedule } : undefined;
  };
  const fail = (cause: unknown) => store.setState({ error: cause instanceof Error ? cause.message : String(cause) });

  async function collect(id: string) {
    const { script } = await host.draft(id);
    const current = scriptOf(id);
    if (!current || !script.trim() || script === current.trigger.script) return;
    await scheduler.save(
      { ...current.task, schedule: { kind: "script", script, minutes: minutesIn(script, current.trigger.minutes) } },
      id,
      false,
    );
  }

  async function close() {
    const { session } = store.getState();
    release();
    release = () => {};
    store.setState({ session: null, writing: null, isWaiting: false, error: "" });
    if (session?.target) await project.sessions.closePluginSession?.(session.target);
  }

  function open(id: string): Promise<void> {
    const operation = opening.then(async () => {
      const { session, error } = store.getState();
      if (session?.taskId === id && (session.target || error)) return;
      const current = scriptOf(id);
      if (!current) return;
      await close();
      store.setState({ session: { taskId: id } });
      const { folder } = await host.draft(id, current.trigger.script);
      const opened = await project.sessions.openPluginSession({
        workspacePath: folder, cwd: folder, title: `编写监听脚本：${current.task.name}`, ephemeral: true,
      });
      if (!opened.sessionId) throw new Error("会话没有建立");
      const target = { ...opened, sessionId: opened.sessionId };
      isGuided = false;
      const stopTurns = project.sessions.watchTurns(target, (event) => {
        if (event.type === "started") return store.setState({ writing: id });
        void collect(id).catch(fail).finally(() => store.setState({ writing: null }));
      });
      // 用户自己改了脚本时，草稿跟着换，AI 下一轮接着新的改。
      let script = current.trigger.script;
      const stopTasks = scheduler.store.subscribe(() => {
        const latest = scriptOf(id);
        if (!latest) return void close().catch(fail);
        if (latest.trigger.script === script) return;
        script = latest.trigger.script;
        if (store.getState().writing !== id) void host.draft(id, script).catch(fail);
      });
      const { activity } = project.sessions;
      const readWaiting = () => {
        const isWaiting = Object.values(activity.getState().entries)
          .some((entry) => entry.sessionId === target.sessionId && entry.agentKey === target.agentKey && entry.status === "waiting");
        if (store.getState().isWaiting !== isWaiting) store.setState({ isWaiting });
      };
      const stopActivity = activity.subscribe(readWaiting);
      release = () => { stopTurns(); stopTasks(); stopActivity(); };
      store.setState({ session: { taskId: id, target } });
    });
    opening = operation.catch(fail);
    return operation;
  }

  /** 第一条消息带上编写说明，收成一行；之后就是普通对话。 */
  function send(text: string): boolean {
    const { session } = store.getState();
    if (!session?.target) return false;
    if (isGuided) return project.conversation.send(session.target, text);
    const message = pluginMessage({ source: "scheduledTasks", foldLabel: "编写说明", folded: scriptGuide, visible: text });
    isGuided = project.conversation.send(session.target, message.text, undefined, { display: message.display });
    return isGuided;
  }

  return {
    store,
    open,
    send,
    close,
    async start(id: string, request: string) {
      await open(id);
      if (!send(request)) throw new Error("要求没有发出去");
    },
  };
}

export type ScriptAssistant = ReturnType<typeof createScriptAssistant>;
