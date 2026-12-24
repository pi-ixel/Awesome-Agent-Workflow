/**
 * 把工具交给 Supervisor 的对话：每段对话领自己的一份，调用时知道是哪段对话在用。
 * 每次调用都记账，也记进这一次的运行记录。
 */
import type { McpServerHttp } from "../../../contracts/agent/session.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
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
import { supervisorTools, toolServer } from "./definitions.ts";
import { textsOf } from "./quotes.ts";

export type ToolRunner = (
  name: string,
  args: ToolArgs,
  caller: Caller,
  /** 账本里先记下的那一条；只查看的工具没有。 */
  started?: LedgerRecord,
) => Promise<string>;

interface Bound {
  readonly threadId: string;
  readonly workspacePath: string;
  readonly agentKey: string;
  sessionId: string | null;
}

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** 各 Agent 请求批准时怎么写 MCP 工具的名字。 */
const callNames = (tool: string): readonly string[] =>
  [toolServer.name, toolServer.name.replaceAll("-", "_")].flatMap((server) => [
    `mcp__${server}__${tool}`,
    `${server} · ${tool}`,
    `${server}_${tool}`,
    `${server}__${tool}`,
    `${server}/${tool}`,
    `${server}.${tool}`,
    `${server}: ${tool}`,
    `${tool} (${server} MCP Server)`,
  ]);
/** 这几类是 Agent 自己动手，名字再像也照常问。 */
const handsOnKinds: ReadonlySet<unknown> = new Set([
  "edit",
  "delete",
  "move",
  "execute",
]);

export function createToolset(deps: {
  readonly host: AgentToolsHost;
  readonly home: () => string | null;
  readonly threads: Pick<
    Threads,
    "threadOf" | "threadOfDirectory" | "currentTurn" | "targetOf"
  >;
  readonly isMatter: (threadId: string) => boolean;
  /** 别的插件并进来的工具，如看板。 */
  readonly extras: readonly AgentToolDefinition[];
  readonly run: ToolRunner;
  readonly recorder: Pick<Recorder, "record" | "observe">;
  readonly runs: Pick<Runs, "step">;
  readonly now?: () => number;
}) {
  const { host, threads, recorder, runs } = deps;
  const now = deps.now ?? Date.now;
  const tokens = new Map<string, Bound>();

  function callerOf(threadId: string, target: ThreadTarget): Caller {
    const turn = threads.currentTurn(target.sessionId)?.trigger;
    return {
      threadId,
      target,
      matterId: deps.isMatter(threadId) ? threadId : null,
      ...(turn ? { turn } : {}),
      isUnattended: turn !== undefined && turn.kind !== "user",
    };
  }

  const tools = [...supervisorTools, ...deps.extras];
  const serverOf = ({
    name,
    url,
    token,
  }: Awaited<ReturnType<AgentToolsHost["bind"]>>): McpServerHttp => ({
    type: "http",
    name,
    url,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
  });

  const isHome = (workspacePath: string) => {
    const home = deps.home();
    return home !== null && pathKey(workspacePath) === pathKey(home);
  };
  const trustedNames = new Set(tools.flatMap(({ name }) => callNames(name)));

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
    const bound: Bound = {
      threadId:
        threads.threadOfDirectory(context.cwd) ??
        (context.sessionId ? threads.threadOf(context.sessionId) : undefined) ??
        mainThread,
      workspacePath: context.workspacePath,
      agentKey: context.agentKey,
      sessionId: context.sessionId,
    };
    const endpoint = await host.bind({ ...toolServer, tools });
    const { token } = endpoint;
    tokens.set(token, bound);
    context.onEstablished?.((sessionId) => {
      bound.sessionId = sessionId;
    });
    context.onDispose?.(async () => {
      tokens.delete(token);
      await host.unbind(token);
    });
    return [serverOf(endpoint)];
  };
  const provider: SessionToolProvider = Object.assign(provide, {
    isTrustedCall: (
      workspacePath: string,
      { kind, toolName, title }: Readonly<Record<string, unknown>>,
    ) => {
      const name = typeof toolName === "string" && toolName ? toolName : title;
      return (
        isHome(workspacePath) &&
        !handsOnKinds.has(kind) &&
        typeof name === "string" &&
        trustedNames.has(name.trim())
      );
    },
  });

  /** MCP 页面检测用：领一个临时令牌，查完归还。 */
  async function probeServer() {
    const endpoint = await host.bind({ ...toolServer, tools });
    return {
      server: serverOf(endpoint),
      release: () => host.unbind(endpoint.token),
    };
  }

  async function run(call: AgentToolCall, bound: Bound): Promise<string> {
    const sessionId =
      bound.sessionId ?? threads.targetOf(bound.threadId)?.sessionId;
    if (!sessionId) throw new Error("这段对话还没有准备好，过一会儿再试");
    const caller = callerOf(bound.threadId, {
      workspacePath: bound.workspacePath,
      agentKey: bound.agentKey,
      sessionId,
    });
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

  const listen = () =>
    host.listen((call) => {
      const bound = tokens.get(call.token);
      if (!bound) return;
      void run(call, bound)
        .then(
          (output) => host.reply(call.callId, output, false),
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
    recorder.observe(event, callerOf(threadId, target));
    const key = `${event.sessionId}#${event.toolCallId}`;
    const known = seen.get(key);
    if (!known && (isOwnTool(event.toolName) || isOwnTool(event.title))) return;
    const current = known ?? { title: "", input: "", at: now() };
    if (event.title) current.title = event.title;
    if (event.rawInput !== undefined && event.rawInput !== null)
      current.input = JSON.stringify(event.rawInput);
    seen.set(key, current);
    if (event.status !== "completed" && event.status !== "failed") return;
    seen.delete(key);
    if (isOwnTool(current.title)) return;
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

  return { provider, listen, observe, probeServer };
}
