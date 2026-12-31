/**
 * 把工具交给 Supervisor 和 Bot 的对话：每个对话领自己的一份，调用时知道是哪个对话、归谁在用。
 * 同一个对话关掉再打开、换一段接着聊，用的还是原来那份：有的 Agent 按目录保留工具连接，
 * 重新打开时带的仍是旧令牌，换了令牌它就什么工具都调不了。能用的工具变了就换一个目录重新领。
 * 每次调用都记账，也记进这一次的运行记录。
 */
import type { McpServerHttp } from "../../../contracts/agent/session.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type { Bot } from "../bots/model.ts";
import type {
  AgentToolCall,
  AgentToolDefinition,
  AgentToolsHost,
} from "../../host/types.ts";
import type { SessionToolProvider } from "../../project/service.ts";
import type { LedgerRecord } from "../ledger/ledger.ts";
import { isOwnTool, toolTitles, type Recorder } from "../ledger/recorder.ts";
import type { Runs } from "../runs/runs.ts";
import {
  mainThread,
  type Threads,
  type ThreadTarget,
} from "../threads/threads.ts";
import type { Caller, ToolArgs } from "./caller.ts";
import { toolServer, toolsFor } from "./definitions.ts";
import { textsOf } from "./quotes.ts";
import { commandOf, mustStop } from "./stops.ts";
import { createTrust } from "./trust.ts";

/** 一轮里用了这么多次工具，就再提醒一次约束。 */
const remindEvery = 8;

type MustAsk = NonNullable<SessionToolProvider["mustAskCall"]>;

export type ToolRunner = (
  name: string,
  args: ToolArgs,
  caller: Caller,
  /** 账本里先记下的那一条；只查看的工具没有。 */
  started?: LedgerRecord,
) => Promise<string>;

interface Bound {
  readonly threadId: string;
  workspacePath: string;
  agentKey: string;
  /** 最近打开的那一段。 */
  sessionId: string | null;
}

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

export function createToolset(deps: {
  readonly host: AgentToolsHost;
  readonly home: () => string | null;
  readonly threads: Pick<
    Threads,
    "threadOf" | "threadOfDirectory" | "currentTurn" | "targetOf"
  >;
  readonly isMatter: (threadId: string) => boolean;
  /** 这段对话归谁：给它哪些工具、记在谁名下都看它。main 是 Supervisor。 */
  readonly ownerOf: (threadId?: string) => {
    readonly bot: Bot;
    readonly isLead: boolean;
  };
  /** 用户让它看的项目里的位置：看这里的文件不逐次问。 */
  readonly canLook: (path: string) => boolean;
  /** 这个会话在给哪件事干活、用户就这件事说过什么；不是它开的会话为 undefined。 */
  readonly saidFor: (session: {
    readonly workspacePath: string;
    readonly sessionId: string;
  }) => string | undefined;
  /** 它开的会话里，这一步只能看的（在想怎么挑错）：动手的调用直接拒绝，不去问用户。 */
  readonly refuses?: (
    session: { readonly workspacePath: string; readonly sessionId: string },
    calls: readonly Readonly<Record<string, unknown>>[],
  ) => boolean;
  /** 这段对话的约束；一轮里连着用很多次工具时再提醒一次。 */
  readonly reminder?: (threadId: string) => string;
  /** 别的插件并进来的工具，如看板。 */
  readonly extras: () => readonly AgentToolDefinition[];
  readonly run: ToolRunner;
  readonly recorder: Pick<Recorder, "record" | "observe">;
  readonly runs: Pick<Runs, "step">;
  readonly now?: () => number;
}) {
  const { host, threads, recorder, runs } = deps;
  const now = deps.now ?? Date.now;
  type Endpoint = Awaited<ReturnType<AgentToolsHost["bind"]>>;
  const tokens = new Map<string, Bound>();
  const endpoints = new Map<string, Promise<Endpoint>>();

  function callerOf(threadId: string, target: ThreadTarget): Caller {
    const turn = threads.currentTurn(target.sessionId);
    const { bot, isLead } = deps.ownerOf(threadId);
    return {
      threadId,
      target,
      ...(isLead ? {} : { bot }),
      matterId: deps.isMatter(threadId) ? threadId : null,
      ...(turn ? { turn: turn.trigger, turnStartedAt: turn.startedAt } : {}),
      isUnattended: turn !== undefined && turn.trigger.kind !== "user",
    };
  }

  const toolsNow = (threadId?: string) =>
    toolsFor(deps.ownerOf(threadId).bot, deps.extras());
  const serverOf = ({ name, url, token }: Endpoint): McpServerHttp => ({
    type: "http",
    name,
    url,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
  });

  const isHome = (workspacePath: string) => {
    const home = deps.home();
    return home !== null && pathKey(workspacePath) === pathKey(home);
  };
  const provide: SessionToolProvider = async (context) => {
    if (!isHome(context.workspacePath)) return [];
    // 只有明确声明不支持 HTTP MCP 的才不给；不少 Agent 支持却不声明。
    const mcp = context.agent?.agentCapabilities.mcpCapabilities;
    if (
      typeof mcp === "object" &&
      mcp !== null &&
      "http" in mcp &&
      mcp.http === false
    )
      return [];
    const threadId =
      threads.threadOfDirectory(context.cwd) ??
      (context.sessionId ? threads.threadOf(context.sessionId) : undefined) ??
      mainThread;
    const endpoint = await endpointOf(threadId, context.cwd);
    const { workspacePath, agentKey, sessionId } = context;
    const bound: Bound = { threadId, workspacePath, agentKey, sessionId };
    tokens.set(endpoint.token, bound);
    context.onEstablished?.((established) => {
      bound.sessionId = established;
    });
    return [serverOf(endpoint)];
  };

  /** 一个目录一份：换过目录的，领的是新的。 */
  function endpointOf(
    threadId: string,
    cwd: string | undefined,
  ): Promise<Endpoint> {
    const key = threads.threadOfDirectory(cwd) ? pathKey(cwd!) : threadId;
    const known = endpoints.get(key);
    if (known) return known;
    const created = host.bind({ ...toolServer, tools: toolsNow(threadId) });
    endpoints.set(key, created);
    // 没领成的不留着，下次再领。
    created.catch(() => endpoints.delete(key));
    return created;
  }

  /** 插件停用时全部收回。 */
  function release() {
    for (const endpoint of endpoints.values())
      void endpoint.then(({ token }) => host.unbind(token)).catch(() => {});
    endpoints.clear();
    tokens.clear();
  }
  const provider: SessionToolProvider = Object.assign(provide, {
    isTrustedCall: createTrust({
      home: deps.home,
      threads,
      tools: () => toolsNow(),
      folderOf: (threadId) => deps.ownerOf(threadId).bot.folder,
      canLook: deps.canLook,
    }),
    mustRefuseCall: (
      ...[workspacePath, asked, origin]: Parameters<MustAsk>
    ): boolean =>
      origin !== undefined &&
      (deps.refuses?.({ workspacePath, sessionId: origin.sessionId }, [
        asked,
        ...(origin.call
          ? [{ kind: origin.call.toolKind, rawInput: origin.call.rawInput }]
          : []),
      ]) ??
        false),
    mustAskCall: (
      ...[workspacePath, asked, origin]: Parameters<MustAsk>
    ): boolean => {
      if (!origin) return false;
      const said = deps.saidFor({
        workspacePath,
        sessionId: origin.sessionId,
      });
      return (
        said !== undefined &&
        mustStop(
          [asked, { rawInput: origin.call?.rawInput }]
            .map(commandOf)
            .join("\n"),
          said,
        )
      );
    },
  });

  /** MCP 页面检测用：领一个临时令牌，查完归还。 */
  async function probeServer() {
    const endpoint = await host.bind({ ...toolServer, tools: toolsNow() });
    return {
      server: serverOf(endpoint),
      release: () => host.unbind(endpoint.token),
    };
  }

  /** 换一段没换成时，最近打开的那个没人在用，在说话的还是原来那段。 */
  function speakerOf({ threadId, sessionId, ...opened }: Bound) {
    const targets = [
      ...(sessionId ? [{ ...opened, sessionId }] : []),
      threads.targetOf(threadId) ?? [],
    ].flat();
    return (
      targets.find((target) => threads.currentTurn(target.sessionId)) ??
      targets[0]
    );
  }

  async function run(call: AgentToolCall, bound: Bound): Promise<string> {
    const target = speakerOf(bound);
    if (!target) throw new Error("这段对话还没有准备好，过一会儿再试");
    const { sessionId } = target;
    const caller = callerOf(bound.threadId, target);
    const { name, arguments: args } = call;
    const at = now();
    const step = (output: string, isFailed: boolean) =>
      runs.step(sessionId, {
        at,
        name,
        title: toolTitles[name] ?? name,
        input: JSON.stringify(args),
        output,
        ...(isFailed ? { isFailed: true as const } : {}),
      });
    try {
      const output = await recorder.record({ name, args }, caller, (started) =>
        deps.run(name, args, caller, started),
      );
      step(output, false);
      return output;
    } catch (cause) {
      step(reasonOf(cause), true);
      throw cause;
    }
  }

  const used = new Map<string, number>();
  /** 消息末尾的提醒离得越来越远：每用几次工具，在结果后面再附一次。 */
  function withReminder(threadId: string, output: string): string {
    const count = (used.get(threadId) ?? 0) + 1;
    used.set(threadId, count % remindEvery);
    const reminder =
      count === remindEvery ? deps.reminder?.(threadId) : undefined;
    return reminder ? `${output}\n\n${reminder}` : output;
  }

  const listen = () =>
    host.listen((call) => {
      const bound = tokens.get(call.token);
      if (!bound) return;
      void run(call, bound)
        .then(
          (output) =>
            host.reply(
              call.callId,
              withReminder(bound.threadId, output),
              false,
            ),
          (cause: unknown) => host.reply(call.callId, reasonOf(cause), true),
        )
        .catch(() => {});
    });

  // ---- Agent 自带的工具 ----

  const seen = new Map<string, { title: string; input: string; at: number }>();

  /** 它自己读文件、跑命令也记下来：账本只记改动和命令，运行记录都记。 */
  function observe(
    threadId: string,
    target: ThreadTarget,
    event: SessionEvent,
  ) {
    if (event.type !== "tool_call" && event.type !== "tool_call_update") return;
    const key = `${event.sessionId}#${event.toolCallId}`;
    const isOwn = isOwnTool(event.toolName) || isOwnTool(event.title);
    if (isOwn) seen.delete(key);
    const known = seen.get(key);
    // 应用给的工具执行时已经记过；之后的更新只有编号，没见过开头的就是它们的。
    if (isOwn || (!known && event.type === "tool_call_update" && !event.title))
      return;
    recorder.observe(event, callerOf(threadId, target));
    const current = known ?? { title: "", input: "", at: now() };
    if (event.title) current.title = event.title;
    if (event.rawInput !== undefined && event.rawInput !== null)
      current.input = JSON.stringify(event.rawInput);
    seen.set(key, current);
    if (event.status !== "completed" && event.status !== "failed") return;
    seen.delete(key);
    runs.step(target.sessionId, {
      at: current.at,
      name: event.kind ?? "tool",
      title: current.title || "用了自带的工具",
      input: current.input,
      output: textsOf(event.rawOutput) || textsOf(event.content),
      isSeen: true,
      ...(event.status === "failed" ? { isFailed: true as const } : {}),
    });
  }

  return { provider, listen, observe, probeServer, release };
}
