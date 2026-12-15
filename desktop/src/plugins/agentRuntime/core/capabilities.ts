import type { SessionPort } from "../types.ts";
import { asRecord } from "../../../shared/valueGuards.ts";
import { supportsImagePrompt } from "../../../contracts/agent/content.ts";

// 能力按操作登记。没有返回数据和没有完成探测是两种不同的结果。
export const operations = {
  connection: [
    "probe",
    "prepare",
    "switch",
    "abortSwitch",
    "status",
    "recover",
    "release",
    "close",
  ],
  session: [
    "list",
    "get",
    "create",
    "load",
    "restore",
    "release",
    "children",
    "fork",
    "forkCursor",
    "rename",
    "delete",
    "archiveEvidence",
  ],
  conversation: [
    "send",
    "image",
    "cancel",
    "subscribe",
    "commands",
    "command",
    "steer",
  ],
  model: ["list", "current", "setModel", "setMode", "setOption"],
  context: ["inspect", "usage", "summarize"],
  interaction: ["pending", "replyPermission", "answer", "reject"],
  tools: [
    "catalog",
    "bind",
    "unbind",
    "refresh",
    "additionalDirectories",
    "browser",
    "ssh",
  ],
  skills: ["list", "active", "refresh"],
  changes: ["summary", "forTurn", "checkUndo", "undo", "revert"],
  execution: ["acquire", "promote", "status", "stop", "release", "isolated"],
} as const;

export type Domain = keyof typeof operations;
type Method<D extends Domain> = (typeof operations)[D][number];
export type Operation = { [D in Domain]: `${D}.${Method<D>}` }[Domain];
export const operationKeys = Object.entries(operations).flatMap(
  ([domain, methods]) =>
    methods.map((method) => `${domain}.${method}` as Operation),
);
export type Implementation = "implemented" | "conditional" | "unsupported";
export type Declarations = {
  readonly [D in Domain]: { readonly [K in Method<D>]: Implementation };
};
export type CapabilityState =
  "available" | "unsupported" | "unknown" | "unavailable";
export type Capability = {
  readonly state: CapabilityState;
  readonly reason?: string;
};
export type CatalogState = "pending" | "ready" | "failed";
export type RuntimeCatalog = { models: CatalogState; commands: CatalogState };
export type Capabilities = Readonly<Record<Operation, Capability>>;

export function declaration(definition: Declarations, key: Operation) {
  const [domain, method] = key.split(".") as [Domain, string];
  const group: Readonly<Record<string, Implementation>> = definition[domain];
  return group?.[method];
}

export function checkDeclarations(definition: Declarations) {
  for (const key of operationKeys) {
    const value = declaration(definition, key);
    if (
      !value ||
      !["implemented", "conditional", "unsupported"].includes(value)
    )
      throw new Error("缺少运行能力声明 " + key);
  }
}

const yes = Object.freeze({ state: "available" } as const);
const no = Object.freeze({
  state: "unsupported",
  reason: "当前运行方式不支持此操作",
} as const);
const unknown = Object.freeze({
  state: "unknown",
  reason: "等待运行环境确认",
} as const);
const failed = Object.freeze({
  state: "unknown",
  reason: "清单读取失败，请刷新后重试",
} as const);
const empty = Object.freeze({
  state: "unavailable",
  reason: "当前会话没有可选项",
} as const);
const busy = Object.freeze({
  state: "unavailable",
  reason: "会话正在处理请求",
} as const);
const closed = Object.freeze({
  state: "unavailable",
  reason: "连接已释放，请重新打开会话",
} as const);

export function supportsRelatedDirectories(port: SessionPort) {
  const capabilities = port.agentInfo?.agentCapabilities;
  return (
    capabilities?.loadSession === true &&
    !!asRecord(
      asRecord(capabilities.sessionCapabilities)?.["additionalDirectories"],
    )
  );
}

export function capability(
  definition: Declarations,
  key: Operation,
  port?: SessionPort,
  running = false,
  released = false,
): Capability {
  const support = declaration(definition, key);
  if (support === "unsupported") return no;
  if (released) return closed;
  if (!port) return support === "implemented" ? yes : unknown;
  const caps = port.agentInfo?.agentCapabilities;
  const extensions = port.extensions?.capabilities;
  if (
    running &&
    (key === "conversation.send" ||
      key === "context.summarize" ||
      key === "changes.undo" ||
      key === "changes.revert")
  )
    return busy;
  switch (key) {
    case "session.load":
    case "session.restore":
      return caps ? (caps.loadSession ? yes : no) : unknown;
    case "session.fork":
      return !caps ? unknown : port.supportsFork ? yes : no;
    case "session.forkCursor":
      return !caps ? unknown : port.supportsForkCursor ? yes : no;
    case "conversation.image":
      return !caps ? unknown : supportsImagePrompt(caps) ? yes : no;
    case "session.children":
      return extensions?.children ? yes : unknown;
    case "conversation.commands":
    case "conversation.command": {
      const state = port.catalogState?.commands;
      if (state === "failed") return failed;
      if (state === "pending") return unknown;
      if (state === "ready")
        return key === "conversation.commands" || extensions?.command
          ? yes
          : empty;
      return extensions?.command ? yes : unknown;
    }
    case "model.list":
    case "model.setModel":
    case "model.current": {
      if (
        key === "model.setModel" &&
        port.selectsModelOnSend &&
        port.models?.availableModels.length
      )
        return yes;
      if (port.catalogState?.models === "failed") return failed;
      if (port.catalogState?.models === "pending") return unknown;
      if (key === "model.current")
        return port.models?.currentModelId ? yes : unknown;
      if (!port.models) return unknown;
      return key === "model.list" || port.models.availableModels.length
        ? yes
        : empty;
    }
    case "model.setMode":
      return port.modes?.availableModes.length ? yes : unknown;
    case "model.setOption":
      return port.configOptions?.length ? yes : unknown;
    case "tools.additionalDirectories":
      return !caps ? unknown : supportsRelatedDirectories(port) ? yes : no;
    case "tools.bind":
    case "tools.unbind":
      return port.acceptsSessionTools === false ? no : !caps ? unknown : yes;
    case "context.inspect":
      return extensions?.context ? yes : unknown;
    case "context.summarize":
      return extensions?.summarize && port.canSummarize === true
        ? yes
        : port.canSummarize === false
          ? empty
          : unknown;
    case "changes.summary":
      return extensions?.diff ? yes : unknown;
    case "changes.revert":
      return extensions?.revert
        ? { state: "unavailable", reason: "需确认历史与文件影响" }
        : unknown;
    default:
      return support === "implemented" ? yes : unknown;
  }
}
