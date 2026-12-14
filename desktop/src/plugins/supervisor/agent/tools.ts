/**
 * 跟进项工具。
 *
 * - Supervisor 的对话：查看、建立、修改跟进项。没有派发工具，开始由人点；
 * - 派发出去的会话：汇报进展和结果。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import type {
  McpServer,
  McpServerHttp,
} from "../../../contracts/acp/protocol.ts";
import type { SessionToolProvider } from "../../project/service.ts";
import type { BoundTools, ToolRunner } from "../../taskBoard/types.ts";
import type { FollowUpEngine, FollowUpPatch } from "../followUps/engine.ts";
import { toReference, type Consultant } from "../sessions/consult.ts";
import {
  toArranged,
  type SessionCandidate,
  type SessionFinder,
} from "../sessions/finder.ts";
import {
  groupOf,
  planText,
  sameProject,
  type ArrangedSession,
  type ArrangedWorkflow,
  statusText,
  type FollowUp,
  type FollowUpStore,
  type Reference,
} from "../followUps/state.ts";
import type { WorkflowSource } from "../workflows/source.ts";

export interface KnownProject {
  readonly path: string;
  readonly name: string;
}

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

function resolveProject(
  input: string,
  known: readonly KnownProject[],
): string | null {
  if (!input || input.toLowerCase() === "none") return null;
  const byPath = known.find((item) => pathKey(item.path) === pathKey(input));
  if (byPath) return byPath.path;
  const byName = known.filter(
    (item) => item.name.toLowerCase() === input.toLowerCase(),
  );
  if (byName.length === 1) return byName[0]!.path;
  const list = known.map((item) => `${item.name}（${item.path}）`).join("、");
  throw new Error(
    byName.length
      ? `有多个项目叫「${input}」，请传完整路径：${byName.map(({ path }) => path).join("、")}`
      : `没有找到项目「${input}」。已知项目：${list || "（无）"}`,
  );
}

const clock = (at: number) =>
  new Date(at).toLocaleString("zh-CN", { hour12: false });

/** 工具调用本身最多等 30 秒，留出余量。 */
const askWaitMs = 20_000;

export function createFollowUpTools(deps: {
  readonly followUps: FollowUpStore;
  readonly engine: FollowUpEngine;
  readonly finder: Pick<SessionFinder, "find" | "get">;
  readonly consultant: Pick<Consultant, "ask" | "get" | "wait" | "assign">;
  readonly workflows: Pick<WorkflowSource, "options">;
  readonly projects: () => readonly KnownProject[];
  readonly taskTitle: (taskId: string) => string | undefined;
  /** 建好后在界面上标出来。 */
  readonly onProposed?: (id: string) => void;
}) {
  const { followUps, engine, finder, consultant } = deps;
  const items = () => followUps.store.getState().items;
  const projectName = (path: string | null) =>
    path === null
      ? "未选项目"
      : (deps.projects().find((item) => pathKey(item.path) === pathKey(path))
          ?.name ?? path);
  const find = (id: string): FollowUp => {
    const item = items().find((other) => other.id === id);
    if (!item) throw new Error(`没有找到跟进项：${id}`);
    return item;
  };
  const progress = (item: FollowUp) =>
    item.status === "queued"
      ? `等待「${engine.blockerOf(item)?.title ?? "前面的工作"}」`
      : item.result
        ? `结果：${item.result.text}`
        : item.isAsking
          ? `在问用户：${item.note}`
          : item.attention === "failed" || item.attention === "unsent"
            ? `原因：${item.note}`
            : engine.progressOf(item)
              ? `进展：${engine.progressOf(item)}`
              : item.status === "running"
                ? "还没有汇报进展"
                : "";

  function list(args: Readonly<Record<string, unknown>>): string {
    const group = text(args.group) || "open";
    if (!["open", "need", "active", "done", "all"].includes(group))
      throw new Error(`group 应为 open / need / active / done / all：${group}`);
    const shown = items().filter((item) =>
      group === "all"
        ? true
        : group === "open"
          ? item.status !== "done"
          : groupOf(item) === group,
    );
    if (!shown.length) return "共 0 条跟进项。";
    const limited = shown.slice(0, 50);
    return [
      `共 ${shown.length} 条跟进项${shown.length > limited.length ? `（展示最近 ${limited.length} 条）` : ""}：`,
      ...limited.map((item) =>
        [
          `- [${item.id}] ${item.title}（${statusText(item)} · ${projectName(item.project)}）`,
          progress(item),
        ]
          .filter(Boolean)
          .join("\n  "),
      ),
    ].join("\n");
  }

  function view(item: FollowUp): string {
    const task = item.taskId ? deps.taskTitle(item.taskId) : undefined;
    return [
      `名称：${item.title}`,
      `ID：${item.id}`,
      `状态：${statusText(item)}`,
      `目标：${item.goal || "（未写）"}`,
      `完成标准：${item.criteria || "（未写）"}`,
      `项目：${projectName(item.project)}`,
      `安排：${planText(item)}`,
      `安排理由：${item.reason || "（无）"}`,
      ...(item.references ?? []).map(
        ({ session, question, answer }) =>
          `参考（来自「${session.title}」）：问：${question}；答：${answer}`,
      ),
      `来由：${item.origin}`,
      ...(progress(item) ? [progress(item)] : []),
      ...(item.result?.evidence ? [`证据：${item.result.evidence}`] : []),
      ...(task ? [`关联待办：[${item.taskId}] ${task}`] : []),
      ...(item.session ? [`会话：${item.session.sessionId}`] : []),
      ...(item.status === "proposed" && item.note ? [item.note] : []),
      "过程：",
      ...item.trace.map(
        (entry) =>
          `- ${clock(entry.at)} ${entry.text}${entry.isIntervention ? "（用户介入）" : ""}`,
      ),
    ].join("\n");
  }

  function describe(session: SessionCandidate): string {
    const facts = [
      projectName(session.workspacePath),
      session.updatedAt
        ? `最后活动 ${new Date(session.updatedAt).toLocaleString("zh-CN", { hour12: false })}`
        : "最后活动时间未知",
      ...(session.contextPercent === null
        ? ["上下文用量未知"]
        : [`上下文已用 ${session.contextPercent}%`]),
      session.agentName,
      ...(session.isArchived ? ["已归档"] : []),
    ].join(" · ");
    return [
      `- [${session.sessionId}] ${session.title}`,
      facts,
      session.blocked
        ? `不能接着用：${session.blocked}`
        : "可以接着用（只能做它所在项目的事）",
      session.forkBlocked
        ? `不能分出：${session.forkBlocked}`
        : "可以分出新会话（只能做它所在项目的事）",
      ...(session.run
        ? [`属于工作流「${session.run.title}」，负责「${session.run.step}」`]
        : []),
      ...(session.snippet
        ? [`第 ${session.turn} 轮提到：${session.snippet}`]
        : []),
      ...(session.editedFiles.length
        ? [
            `改过：${session.editedFiles.slice(0, 8).join("、")}${session.editedFiles.length > 8 ? ` 等 ${session.editedFiles.length} 个文件` : ""}`,
          ]
        : []),
      ...(session.uncommitted.length
        ? [`其中还没提交：${session.uncommitted.slice(0, 8).join("、")}`]
        : []),
      ...(session.history.length
        ? [`在跟进项里做完过：${session.history.join("、")}`]
        : []),
    ].join("\n  ");
  }

  async function findSessions(
    args: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const limit =
      typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.max(1, Math.min(20, Math.trunc(args.limit)))
        : 8;
    const sessions = await finder.find({
      query: text(args.query),
      project: resolveProject(text(args.project), deps.projects()),
      limit,
    });
    return sessions.length
      ? `找到 ${sessions.length} 个会话，越靠前越相关：\n${sessions.map(describe).join("\n")}`
      : "没有找到相关的会话。";
  }

  /** 按会话 ID 选中要用的旧会话，用不了时说明原因。 */
  async function arrange(
    sessionId: string,
    isFork: boolean,
    exceptId?: string,
  ): Promise<ArrangedSession> {
    const found = await finder.get(sessionId, { exceptId });
    if (!found)
      throw new Error(`没有找到会话 ${sessionId}，请用 session_find 重新查找`);
    const blocked = isFork ? found.forkBlocked : found.blocked;
    if (blocked)
      throw new Error(
        `「${found.title}」现在不能${isFork ? "分出新会话" : "接着用"}：${blocked}`,
      );
    return toArranged(found, isFork);
  }

  async function askSession(
    args: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const sessionId = text(args.sessionId);
    const found = await finder.get(sessionId);
    if (!found)
      throw new Error(`没有找到会话 ${sessionId}，请用 session_find 重新查找`);
    const followUpId = text(args.followUpId) || null;
    if (followUpId) find(followUpId);
    const id = consultant.ask({
      session: toArranged(found),
      question: text(args.question),
      by: "supervisor",
      followUpId,
    });
    return `已向「${found.title}」的副本提问，用 session_ask_result 取回答。\n提问 ID：${id}`;
  }

  async function askResult(
    args: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const asked = await consultant.wait(text(args.id), askWaitMs);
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
      `这是它当时知道的情况，不一定还对。要带给执行的会话时，把提问 ID ${asked.id} 写进 references，不用抄进 goal。`,
    ].join("\n");
  }

  function referencesOf(value: unknown): readonly Reference[] {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.map(text))].filter(Boolean).map((id) => {
      const asked = consultant.get(id);
      if (asked?.status !== "answered")
        throw new Error(`这次提问没有可用的回答：${id}`);
      return toReference(asked);
    });
  }

  /** 起点用「工作流 ID/起点 ID」表示。 */
  const workflowKey = (option: {
    readonly workflowId: string;
    readonly entry: string;
  }) => `${option.workflowId}/${option.entry}`;

  function listWorkflows(): string {
    const options = deps.workflows.options.getState();
    return options.length
      ? `可以用的工作流：\n${options
          .map((option) =>
            [`- [${workflowKey(option)}] ${option.name}`, option.description]
              .filter(Boolean)
              .join("\n  "),
          )
          .join("\n")}`
      : "现在没有可用的工作流，用会话来做。";
  }

  function chooseWorkflow(value: unknown): ArrangedWorkflow | undefined {
    const key = text(value);
    if (!key || key.toLowerCase() === "none") return undefined;
    const found = deps.workflows.options
      .getState()
      .find((option) => workflowKey(option) === key);
    if (!found)
      throw new Error(`没有工作流 ${key}，请用 workflow_list 查看可用的`);
    return { id: found.workflowId, entry: found.entry, name: found.name };
  }

  const runChatTool: ToolRunner = async (name, args) => {
    switch (name) {
      case "session_find":
        return findSessions(args);
      case "session_ask":
        return askSession(args);
      case "session_ask_result":
        return askResult(args);
      case "workflow_list":
        return listWorkflows();
      case "follow_up_list":
        return list(args);
      case "follow_up_get":
        return view(find(text(args.id)));
      case "follow_up_propose": {
        const taskId = text(args.taskId) || null;
        if (taskId && deps.taskTitle(taskId) === undefined)
          throw new Error(`没有找到看板待办：${taskId}`);
        const sessionId = text(args.sessionId);
        const workflow = chooseWorkflow(args.workflow);
        if (sessionId && workflow)
          throw new Error("sessionId 和 workflow 只能传一个");
        const arrangement = sessionId
          ? await arrange(sessionId, args.fork === true)
          : null;
        const project =
          resolveProject(text(args.project), deps.projects()) ??
          arrangement?.workspacePath ??
          null;
        if (arrangement && !sameProject(project, arrangement.workspacePath))
          throw new Error(
            `「${arrangement.title}」属于项目「${projectName(arrangement.workspacePath)}」，不能用来做别的项目的事`,
          );
        const references = referencesOf(args.references);
        const request = text(args.request);
        const id = await engine.create(
          {
            title: text(args.title),
            goal: text(args.goal),
            criteria: text(args.criteria),
            project,
            arrangement,
            workflow,
            references,
            reason: text(args.reason),
            origin: request ? `你说：${request}` : "Supervisor 建议",
            taskId,
          },
          "supervisor",
        );
        for (const asked of consultant.assign(id))
          await engine.noteAsked(id, asked);
        deps.onProposed?.(id);
        return `「${text(args.title)}」等用户确认。${project ? "" : "还没有项目，请问用户放在哪个项目，或让用户在跟进项上选择。"}\n跟进项 ID：${id}`;
      }
      case "follow_up_update": {
        const item = find(text(args.id));
        const patch: {
          -readonly [Key in keyof FollowUpPatch]: FollowUpPatch[Key];
        } = {};
        for (const key of ["title", "goal", "criteria", "reason"] as const)
          if (args[key] !== undefined) patch[key] = text(args[key]);
        if (args.project !== undefined)
          patch.project = resolveProject(text(args.project), deps.projects());
        const workflow = chooseWorkflow(args.workflow);
        if (workflow && text(args.sessionId))
          throw new Error("sessionId 和 workflow 只能传一个");
        if (workflow) patch.workflow = workflow;
        // 原来安排了工作流时，传 none 改回新建会话。
        else if (text(args.workflow) && item.workflow) patch.arrangement = null;
        const sessionId =
          text(args.sessionId) ||
          // 只改用法，会话不变。
          (args.fork === undefined || workflow
            ? ""
            : (item.arrangement?.sessionId ?? ""));
        if (sessionId)
          patch.arrangement =
            sessionId.toLowerCase() === "none"
              ? null
              : await arrange(sessionId, args.fork === true, item.id);
        if (args.references !== undefined) {
          const added = referencesOf(args.references);
          const ids = new Set(added.map((entry) => entry.id));
          patch.references = [
            ...(item.references ?? []).filter((entry) => !ids.has(entry.id)),
            ...added,
          ];
        }
        await engine.edit(item.id, patch, "supervisor");
        return `已修改跟进项「${find(item.id).title}」，等用户确认。`;
      }
      default:
        throw new Error(`未知工具：${name}`);
    }
  };

  /** 派发出去的会话：汇报落到它自己的那条跟进项上。 */
  function createReportProvider(
    bind: (run: ToolRunner) => Promise<BoundTools>,
  ): SessionToolProvider {
    return async (context): Promise<readonly McpServer[]> => {
      const { workspacePath, agentKey } = context;
      if (!engine.isDispatched(context)) return [];
      const mcp = context.agent?.agentCapabilities.mcpCapabilities;
      if (
        typeof mcp === "object" &&
        mcp !== null &&
        "http" in mcp &&
        mcp.http === false
      )
        return [];
      let { sessionId } = context;
      const bound = await bind(async (name, args) => {
        if (name !== "follow_up_report") throw new Error(`未知工具：${name}`);
        const item =
          sessionId &&
          engine.reporterOf({ workspacePath, agentKey, sessionId });
        if (!item)
          throw new Error(
            "这个工具只给正在执行跟进项的会话用，这里不用汇报，直接回复用户",
          );
        const kind =
          args.kind === "result" || args.kind === "question"
            ? args.kind
            : "progress";
        const content = text(args.text);
        if (!content) throw new Error("请写明汇报内容");
        await engine.report(item.id, {
          kind,
          text: content,
          evidence: text(args.evidence),
        });
        return {
          result: "结果已记下，等用户验收",
          question: "问题已转给用户，请停下等回复",
          progress: "进展已记下",
        }[kind];
      });
      context.onEstablished?.((established) => {
        sessionId = established;
      });
      context.onDispose?.(bound.release);
      return [bound.server];
    };
  }

  /** MCP 页面检测用：临时领一个令牌列出工具，调用不会落到任何跟进项。 */
  const probe =
    (bind: (run: ToolRunner) => Promise<BoundTools>) =>
    (): Promise<{
      readonly server: McpServerHttp;
      readonly release: () => Promise<void>;
    }> =>
      bind(() => Promise.reject(new Error("本会话没有关联跟进项")));

  return { runChatTool, createReportProvider, probe };
}
