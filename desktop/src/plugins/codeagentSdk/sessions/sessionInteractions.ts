import { interactionDomain } from "../../agentRuntime/service.ts";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type {
  PermissionOption,
  RuntimeSessionOptions,
} from "../../agentRuntime/types.ts";
import type { SdkTransport } from "./transport.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { dispatchError } from "./extensions.ts";
import { sdkPermissionTool } from "./permission.ts";
import { rows } from "./sessionMessages.ts";

type Kind = "permission" | "question";
type Data = Readonly<Record<string, unknown>>;
type Pending = { controller: AbortController; callId?: string | null };
const permissionOptions: PermissionOption[] = [
  { optionId: "once", name: "仅本次允许", kind: "allow_once" },
  { optionId: "always", name: "始终允许", kind: "allow_always" },
  { optionId: "reject", name: "拒绝", kind: "reject_once" },
];

function questions(raw: unknown) {
  return rows(raw).map((q) => ({
    question: asString(q.question) ?? "",
    header: asString(q.header) ?? "",
    multiSelect: q.multiSelect === true,
    options: rows(q.options).map((o) => ({
      label: asString(o.label) ?? "",
      description: asString(o.description) ?? "",
    })),
  }));
}

// 缺失时等清单或事件补充。标识冲突时不向任何 MCP 调用归属这次决策。
function permissionCallId(props: Data, previous?: string | null) {
  for (const id of [asRecord(props.tool)?.callID, props.callID]) {
    if (id === undefined) continue;
    if (
      typeof id !== "string" ||
      !id.trim() ||
      (previous !== undefined && previous !== id)
    )
      return null;
    previous = id;
  }
  return previous;
}

// 连接拥有在途和结果未知的答复。替换会话不丢失记录，关闭整个连接后可一并回收。
const unconfirmed = new WeakMap<SdkTransport, Set<string>>();

/** 同一请求在列表与事件中只展示一次。已发出的答复在结果未知时也不再提交。 */
export class SessionInteractions {
  private readonly pending = new Map<string, Pending>();
  private readonly settled = new Set<string>();
  private isStopped = false;
  private readonly replies: Set<string>;
  private readonly scope: string;

  constructor(
    private readonly sessionId: string,
    private readonly directory: string,
    private readonly transport: SdkTransport,
    private readonly hooks: RuntimeSessionOptions,
    private readonly warn: (message: string) => void,
    workspaceId: string | null,
    private readonly onPermission?: (callId: string, allowed: boolean) => void,
  ) {
    this.scope = JSON.stringify([pathKey(directory), workspaceId, sessionId]);
    this.replies = unconfirmed.get(transport) ?? new Set();
    unconfirmed.set(transport, this.replies);
  }

  start() {
    this.isStopped = false;
  }

  stop() {
    this.isStopped = true;
    for (const key of this.pending.keys()) {
      this.settled.add(key);
      this.withdraw(key);
    }
  }

  handle(type: string, props: Data) {
    const kind = type.startsWith("permission.") ? "permission" : "question";
    if (props.sessionID !== this.sessionId) return;
    if (
      type === "permission.asked" ||
      type === "permission.updated" ||
      type === "question.asked"
    ) {
      this.ask(kind, props);
    } else if (typeof props.requestID === "string") {
      this.finish(kind + ":" + props.requestID);
    }
  }

  reconcile(
    kind: Kind,
    requests: Data[],
    buffered: readonly { type: string; props: Data }[] = [],
  ) {
    const remaining = new Set<string>();
    // 恢复时先核对快照再回放已校验归属的增量，旧清单不能提前终结增量中的请求。
    for (const { type, props } of buffered) {
      if (
        (type === kind + ".asked" || type === kind + ".updated") &&
        typeof props.id === "string"
      )
        remaining.add(kind + ":" + props.id);
    }
    for (const item of requests) {
      if (item.sessionID !== this.sessionId || typeof item.id !== "string")
        continue;
      remaining.add(kind + ":" + item.id);
      this.ask(kind, item);
    }
    for (const reply of this.replies) {
      if (
        reply.startsWith(this.scope + kind + ":") &&
        !remaining.has(reply.slice(this.scope.length))
      )
        this.replies.delete(reply);
    }
    for (const key of this.pending.keys()) {
      if (key.startsWith(kind + ":") && !remaining.has(key)) this.finish(key);
    }
  }

  private finish(key: string) {
    this.replies.delete(this.scope + key);
    this.settled.add(key);
    this.withdraw(key);
  }

  private withdraw(key: string) {
    const pending = this.pending.get(key);
    this.pending.delete(key);
    pending?.controller.abort();
  }

  private ask(kind: Kind, props: Data) {
    const id = asString(props.id);
    if (!id || this.isStopped) return;
    const key = kind + ":" + id;
    // 同一请求的事件和列表可能分别携带目标、建议规则，后到的数据不能重启决策。
    if (this.settled.has(key)) return;
    const previous = this.pending.get(key);
    if (previous) {
      if (kind === "permission")
        previous.callId = permissionCallId(props, previous.callId);
      return;
    }
    const reply = this.scope + key;
    if (this.replies.has(reply)) {
      this.warn("上次审批或答复结果未知，未自动重发。请核对会话状态。");
      return;
    }
    const pending = {
      controller: new AbortController(),
      callId: kind === "permission" ? permissionCallId(props) : undefined,
    };
    this.pending.set(key, pending);
    void this.respond(kind, id, props, pending.controller.signal)
      .then(async (response) => {
        if (this.pending.get(key) !== pending || this.replies.has(reply))
          return;
        if (!response) {
          this.withdraw(key);
          return;
        }
        const [method, params] = response;
        this.replies.add(reply);
        const ok = await this.transport.request(method, {
          directory: this.directory,
          requestID: id,
          ...params,
        });
        if (ok !== true) throw new Error("答复未确认");
        if (!this.isStopped && method === "permission.reply" && pending.callId)
          this.onPermission?.(pending.callId, params.reply !== "reject");
        this.finish(key);
      })
      .catch((error: unknown) => {
        const { outcome } = dispatchError(error);
        if (outcome === "not_sent" || outcome === "rejected") {
          this.replies.delete(reply);
          if (this.pending.get(key) !== pending) return;
          this.withdraw(key);
          this.warn("审批或答复未送达，请重新连接并再次确认。");
          return;
        }
        if (this.pending.get(key) !== pending) return;
        this.withdraw(key);
        this.settled.add(key);
        this.warn("无法确认审批或答复是否送达，请检查会话状态。未自动重发。");
      });
  }

  private async respond(
    kind: Kind,
    requestId: string,
    props: Data,
    signal: AbortSignal,
  ): Promise<[string, Data] | null> {
    const tool = asRecord(props.tool);
    if (kind === "permission") {
      const result = await interactionDomain(this.hooks).replyPermission?.(
        this.sessionId,
        sdkPermissionTool(props, this.sessionId, requestId),
        permissionOptions,
        { requestId, signal, dismissOptionId: "reject" },
      );
      // 内部清理没有产生用户决定。缺少审批处理器时仍按安全缺省拒绝。
      if (result?.outcome === "cancelled") return null;
      const selected = result?.optionId;
      return [
        "permission.reply",
        {
          reply:
            selected === "once" || selected === "always" ? selected : "reject",
        },
      ];
    }
    const list = questions(props.questions);
    const result = await interactionDomain(this.hooks).answer?.(
      this.sessionId,
      requestId,
      list,
      asString(tool?.name),
      signal,
    );
    if (result === null) return null;
    if (
      result?.cancelled ||
      !result?.answers ||
      result.answers.length !== list.length
    )
      return ["question.reject", {}];
    return [
      "question.reply",
      {
        answers: result.answers.map((answer) =>
          answer.note ? [...answer.values, answer.note] : [...answer.values],
        ),
      },
    ];
  }
}
