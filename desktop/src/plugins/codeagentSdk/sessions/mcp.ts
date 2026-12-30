import type {
  ProjectMcpEntry,
  ProjectMcpHost,
  RuntimeMcp,
  RuntimeMcpEntry,
  RuntimeMcpSnapshot,
} from "../../../contracts/mcp/runtime.ts";
import {
  asRecord,
  asString,
  nonnegativeInteger,
} from "../../../shared/valueGuards.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type { SdkTransport } from "./transport.ts";

const gatewayName = "plugin:aaw:session";
const gatewayHelp =
  "AAW 的内置和项目工具通过 mcp__plugin_aaw_session__list 列出服务，传 server 查看工具，再用 mcp__plugin_aaw_session__call 传 server、tool 和 arguments 调用。浏览器服务为 browser，任务看板为 aaw-task-board，可视化为 aaw-visual。仅使用当前会话实际列出的工具。";

export function gatewayContext(transport: SdkTransport) {
  return transport.plugins?.includes(gatewayName)
    ? { system: gatewayHelp }
    : {};
}

// 原生宿主只向绑定了工具的会话返回此入口。项目清单和切换候选不执行连接。
export async function activateSessionTools(
  transport: SdkTransport,
  directory: string,
) {
  if (!transport.plugins?.includes(gatewayName)) return;
  await transport.request("mcp.connect", { directory, name: gatewayName });
}

interface Status {
  source: string;
  connection: RuntimeMcpEntry["connection"];
  issue?: string;
}

const scopes = new Map([
  ["local", "项目本机"],
  ["project", "仓库共享"],
  ["user", "用户配置"],
  ["enterprise", "企业配置"],
  ["managed", "服务托管"],
  ["dynamic", "会话临时插件"],
  ["additional", "关联目录"],
]);

// 服务原始报错可能含地址、命令、环境变量、令牌。只显示已识别的原因。
function failure(error: unknown): string {
  const value = asString(error) ?? "";
  if (/timeout|timed out|超时/i.test(value)) return "连接超时";
  if (/ECONNREFUSED|refused|拒绝连接/i.test(value)) return "服务拒绝连接";
  if (/ENOENT|not found|找不到/i.test(value)) return "找不到启动程序或服务";
  if (/401|403|unauthorized|forbidden/i.test(value))
    return "认证或访问权限不足";
  return "服务启动或连接失败";
}

function statuses(raw: unknown) {
  const records = asRecord(raw);
  if (!records) throw new Error();
  const result = new Map<string, Status>();
  for (const [name, value] of Object.entries(records)) {
    const status = asRecord(value);
    if (!name.trim() || !status || typeof status.status !== "string")
      throw new Error();
    const source = asString(status.scope) ?? "unknown";
    switch (status.status) {
      case "pending":
        result.set(name, { source, connection: "unknown", issue: "等待连接" });
        break;
      case "connected":
        if (source === "dynamic" && status.tool_count === 0) {
          result.set(name, {
            source,
            connection: "unknown",
            issue: "已连接，尚未核实工具清单",
          });
          break;
        }
        result.set(name, { source, connection: "connected" });
        break;
      case "disabled":
        result.set(name, { source, connection: status.status });
        break;
      case "needs_auth":
      case "needs_client_registration":
        result.set(name, {
          source,
          connection: "login",
          issue: status.status === "needs_auth" ? "等待登录" : "等待客户端注册",
        });
        break;
      case "failed":
      case "disconnected":
        result.set(name, {
          source,
          connection: "failed",
          issue: failure(status.error),
        });
        break;
      default:
        result.set(name, {
          source,
          connection: "unknown",
          issue: "服务状态无法确认",
        });
    }
  }
  return result;
}

function reloaded(raw: unknown) {
  const report = asRecord(asRecord(asRecord(raw)?.results)?.mcp);
  return (
    report?.failed === 0 &&
    nonnegativeInteger(report.success) &&
    Array.isArray(report.errors) &&
    !report.errors.length
  );
}

function canManage(entry: ProjectMcpEntry, current?: Status) {
  return (
    entry.ownership === "managed" &&
    entry.pendingReload &&
    (!current || current.source === "local")
  );
}

function verified(entry: ProjectMcpEntry, current?: Status) {
  if (entry.configuration === "removed") return !current;
  if (entry.configuration === "disabled")
    return (
      !current ||
      (current.source === "local" && current.connection === "disabled")
    );
  return (
    current?.source === "local" &&
    current.connection !== "unknown" &&
    current.connection !== "disabled"
  );
}

function shouldConnect(entry: ProjectMcpEntry, current?: Status) {
  return (
    !entry.issue &&
    entry.ownership !== "elsewhere" &&
    entry.ownership !== "conflict" &&
    entry.configuration !== "removed" &&
    entry.configuration !== "disabled" &&
    !/^aaw-(?:browser|remote-project|task-board|visual|workflow-(?:result|authoring))(?:-|$)/i.test(
      entry.name,
    ) &&
    (!current
      ? entry.configuration === "saved" &&
        (entry.source === "local" || entry.source === "user")
      : current.connection === "failed" &&
        current.source === entry.source &&
        ["local", "user", "project", "managed", "enterprise"].includes(
          current.source,
        ))
  );
}

type Evidence = Pick<
  RuntimeMcpEntry,
  "permissionDecision" | "invocation" | "invokedTool"
>;
const sharedEntry = "plugin:aaw:session";

function withEvidence(
  item: RuntimeMcpEntry,
  evidence?: Evidence,
): RuntimeMcpEntry {
  if (
    evidence?.invokedTool &&
    item.ownership === "managed" &&
    item.configuration === "saved" &&
    !item.pendingReload &&
    item.connection === "unknown"
  ) {
    return {
      ...item,
      ...evidence,
      connection: evidence.invocation === "succeeded" ? "connected" : "unknown",
      issue:
        evidence.invocation === "succeeded"
          ? undefined
          : "当前会话工具调用失败",
    };
  }
  return { ...item, ...evidence };
}
type Reason = "native" | "managed";

function serverName(tool?: string) {
  const id = /^mcp__(.+?)__.+$/.exec(tool ?? "")?.[1];
  return id?.replace(/^plugin_aaw_/, "plugin:aaw:");
}

/** 只有用户正在查看的真实项目能激活。所有请求串行核对，同名服务不会重复连接。 */
export class SessionMcp implements RuntimeMcp {
  private state: RuntimeMcpSnapshot = {
    pending: false,
    entries: [],
    revision: 0,
  };
  private readonly listeners = new Set<() => void>();
  private readonly evidence = new Map<string, Evidence>();
  private readonly visible = new Set<string>();
  private inventoryRevision = 0;
  private needsNativeReload = false;
  private pendingManifest = false;
  private manifestVersion = 0;
  idle() {
    if (this.pendingManifest && this.isActive && !this.isClosed)
      void this.refresh();
  }
  private readonly permissions = new Map<
    string,
    Evidence["permissionDecision"]
  >();
  private queue = Promise.resolve();
  private epoch = 0;
  private isActive = false;
  private isClosed = false;
  private isReconnecting = false;

  constructor(
    private readonly directory: string,
    private readonly transport: SdkTransport,
    private readonly project: ProjectMcpHost,
    private readonly refreshTools: () => void,
    private readonly idleSession?: () => string | undefined,
  ) {}

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(patch: Partial<RuntimeMcpSnapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  activate() {
    this.isActive = true;
    void this.refresh();
    return () => {
      this.isActive = false;
      this.epoch++;
    };
  }

  close() {
    this.isClosed = true;
    this.epoch++;
    this.listeners.clear();
    this.visible.clear();
    this.evidence.clear();
    this.permissions.clear();
  }

  disconnected() {
    this.isReconnecting = true;
    this.epoch++;
    this.inventoryRevision++;
    this.visible.clear();
    this.evidence.clear();
    this.permissions.clear();
    this.publish({
      pending: false,
      entries: [],
      issue: "连接已断开，等待重新核对",
    });
  }

  recovered() {
    this.isReconnecting = false;
    void this.refresh();
  }

  workspaceTools(read: Promise<readonly string[]>) {
    const revision = ++this.inventoryRevision;
    const update = (names: readonly string[]) => {
      if (this.isClosed || revision !== this.inventoryRevision) return;
      this.visible.clear();
      for (const tool of names) {
        const server = serverName(tool);
        if (server) this.visible.add(server);
      }
      this.publish({
        entries: this.state.entries.map((entry) => ({
          ...entry,
          isWorkspaceVisible: this.visible.has(entry.name),
        })),
      });
    };
    void read.then(update, () => update([]));
  }

  // 只接受已获服务回执的授权，且仅用于对应工具调用。成功调用也不证明持续授权。
  permission(callId: string, allowed: boolean) {
    if (this.isClosed || this.isReconnecting) return;
    this.permissions.set(callId, allowed ? "approved" : "denied");
    if (this.permissions.size > 256)
      this.permissions.delete(this.permissions.keys().next().value!);
  }

  observe(event: SessionEvent) {
    if (
      this.isClosed ||
      this.isReconnecting ||
      (event.type !== "tool_call" && event.type !== "tool_call_update") ||
      (event.status !== "completed" && event.status !== "failed") ||
      event.removed
    )
      return;
    let name = serverName(event.toolName);
    if (!name) return;
    let invokedTool: string | undefined;
    if (name === sharedEntry) {
      const input = asRecord(event.rawInput);
      const server = asString(input?.server);
      invokedTool = asString(input?.tool) ?? undefined;
      if (
        event.toolName !== "mcp__plugin_aaw_session__call" ||
        !server ||
        !invokedTool
      )
        return;
      name = "plugin:aaw:" + server;
    }
    const evidence: Evidence = {
      invokedTool,
      permissionDecision: this.permissions.get(event.toolCallId),
      invocation:
        event.status === "completed" &&
        asRecord(event.rawOutput)?.isError !== true
          ? "succeeded"
          : "failed",
    };
    this.permissions.delete(event.toolCallId);
    this.evidence.set(name, evidence);
    this.publish({
      entries: this.state.entries.map((item) =>
        item.name === name ? withEvidence(item, evidence) : item,
      ),
    });
  }

  refresh(name?: string, reason?: Reason) {
    if (reason === "managed" && this.transport.reloadPlugins) {
      this.pendingManifest = true;
      this.manifestVersion++;
      this.publish({ issue: "会话插件待更新，空闲后自动核对" });
    }
    const epoch = this.epoch;
    const current = () =>
      this.isActive &&
      !this.isClosed &&
      !this.isReconnecting &&
      epoch === this.epoch;
    this.queue = this.queue.then(async () => {
      if (!current()) return;
      this.publish({
        pending: true,
        issue: this.pendingManifest ? "会话插件待更新，正在核对" : undefined,
      });
      if (reason) {
        this.evidence.clear();
        this.permissions.clear();
        this.inventoryRevision++;
        this.visible.clear();
        if (reason === "native") this.needsNativeReload = true;
      }
      let issue = "无法读取项目服务状态，未更改配置";
      try {
        const request = async (
          method: string,
          params: Record<string, unknown> = {},
        ) => {
          if (!current()) throw new Error();
          const raw = await this.transport.request(method, {
            directory: this.directory,
            ...params,
          });
          if (!current()) throw new Error();
          return raw;
        };
        const read = async () => statuses(await request("mcp.status"));
        if (this.pendingManifest && this.transport.reloadPlugins) {
          const id = this.idleSession?.();
          const version = this.manifestVersion;
          const valid = () =>
            current() &&
            !!id &&
            this.idleSession?.() === id &&
            version === this.manifestVersion;
          if (id) {
            try {
              await this.transport.reloadPlugins(id, valid);
              if (valid()) {
                this.pendingManifest = false;
                this.refreshTools();
              }
            } catch {
              // 保留原连接与草稿，禁用的工具由宿主立即停止转发。
            }
          }
        }
        let live = await read();
        if (!current()) return;
        issue = "无法核对本机 MCP 配置或归属，请检查配置文件后重试";
        const { entries, revision } = await this.project.sync(
          this.directory,
          Object.fromEntries(Array.from(live, ([id, row]) => [id, row.source])),
          name,
        );
        if (!current()) return;
        const errors = new Map<string, string>();
        const pending = entries.filter((item) =>
          canManage(item, live.get(item.name)),
        );
        const action = async (
          id: string,
          method: "mcp.connect" | "mcp.disconnect",
        ) => {
          try {
            if ((await request(method, { name: id })) !== true)
              throw new Error();
          } catch {
            errors.set(
              id,
              method === "mcp.connect" ? "连接未确认" : "断开未确认",
            );
          }
        };
        issue = "服务状态无法核对，请重新读取";
        // 只断开已核实属于 AAW 且本次确实有变动的 local 连接，绝不碰同名外部服务。
        for (const entry of pending) {
          if (!current()) return;
          if (live.get(entry.name)?.connection === "connected")
            await action(entry.name, "mcp.disconnect");
        }
        let changed = false;
        if ((!name && this.needsNativeReload) || pending.length) {
          const ok = await request("server.reload", {
            scope: "project",
            types: ["mcp"],
          }).then(reloaded, () => false);
          if (!current()) return;
          changed = ok;
          live = await read();
          if (!current()) return;
          if (!ok) {
            for (const entry of pending)
              errors.set(entry.name, "配置已保存，项目重载失败");
            if (this.needsNativeReload)
              errors.set("", "配置已保存，项目重载失败，请重试");
          } else {
            this.needsNativeReload = false;
          }
        }
        for (const entry of entries) {
          const id = entry.name;
          if (
            !this.transport.plugins?.includes(id) ||
            entry.source !== "dynamic" ||
            live.get(id)?.issue !== "等待连接" ||
            !current()
          )
            continue;
          try {
            await request("mcp.connect", { name: id });
            live = await read();
            if (live.get(id)?.connection === "connected") changed = true;
          } catch (error) {
            errors.set(
              id,
              String(error).includes("尚未完成工具初始化")
                ? "等待连接，当前服务尚未完成工具初始化"
                : "等待连接，请重新核对",
            );
          }
        }
        const connect = entries.filter(
          (item) =>
            !errors.has(item.name) && shouldConnect(item, live.get(item.name)),
        );
        for (const item of connect) {
          if (!current()) return;
          await action(item.name, "mcp.connect");
        }
        if (connect.length) {
          live = await read();
          changed = true;
          for (const item of connect) {
            if (!live.has(item.name))
              errors.set(item.name, "服务未报告连接结果");
            else if (live.get(item.name)?.connection === "connected")
              errors.delete(item.name);
          }
        }
        if (!current()) return;
        const confirmed: string[] = [];
        for (const entry of pending) {
          if (errors.has(entry.name)) continue;
          if (verified(entry, live.get(entry.name))) confirmed.push(entry.name);
          else errors.set(entry.name, "项目重载后未能核对生效状态");
        }
        if (confirmed.length) {
          issue = "项目配置已发生变化，请重新核对";
          await this.project.confirm(this.directory, revision, confirmed);
          if (!current()) return;
        }
        const rows = entries.map((item): RuntimeMcpEntry => {
          const status = live.get(item.name);
          const mismatch = status && status.source !== item.source;
          const issue =
            item.issue ??
            (mismatch
              ? "服务来源已变更，未确认项目归属"
              : status?.connection === "failed" && !item.pendingReload
                ? status.issue
                : (errors.get(item.name) ?? status?.issue));
          return withEvidence(
            {
              ...item,
              isWorkspaceVisible: this.visible.has(item.name),
              source: scopes.get(item.source ?? "") ?? "来源未确认",
              connection: status?.connection ?? "unknown",
              issue,
              pendingReload: item.pendingReload && errors.has(item.name),
            },
            this.evidence.get(item.name),
          );
        });
        if (this.pendingManifest)
          errors.set(
            "",
            this.idleSession?.()
              ? "会话插件待更新，原会话或工具尚未核实，可重试"
              : "会话插件待更新，空闲后自动核对",
          );
        const previous = this.state;
        this.publish({
          entries: name
            ? [...previous.entries.filter((row) => row.name !== name), ...rows]
            : rows,
          pending: false,
          issue: errors.get(""),
          revision: previous.revision + (changed ? 1 : 0),
        });
        if (changed && current()) this.refreshTools();
      } catch {
        if (current()) this.publish({ issue, pending: false });
      }
    });
    return this.queue;
  }
}
