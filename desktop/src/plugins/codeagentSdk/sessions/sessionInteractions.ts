import { interactionDomain } from "../../agentRuntime/service.ts";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type {
  PermissionOption,
  RuntimeSessionOptions,
} from "../../agentRuntime/types.ts";
import type { SdkTransport } from "./transport.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { dispatchError } from "./extensions.ts";
import { rows } from "./sessionMessages.ts";

type Kind = "permission" | "question";
type Data = Readonly<Record<string, unknown>>;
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

// 连接拥有在途和结果未知的答复。替换会话不丢失记录，关闭整个连接后可一并回收。
const unconfirmed = new WeakMap<SdkTransport, Set<string>>();

/** 同一请求在列表与事件中只展示一次。已发出的答复在结果未知时也不再提交。 */
export class SessionInteractions {
  private readonly pending = new Map<string, Data>();
  private readonly settled = new Set<string>();
  private isDisposed = false;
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

  dispose() {
    this.isDisposed = true;
    this.pending.clear();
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

  reconcile(kind: Kind, requests: Data[]) {
    const remaining = new Set<string>();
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
    this.pending.delete(key);
    this.settled.add(key);
  }

  private ask(kind: Kind, props: Data) {
    const id = asString(props.id);
    if (!id || this.isDisposed) return;
    const key = kind + ":" + id;
    if (this.settled.has(key)) return;
    const previous = this.pending.get(key);
    if (previous && JSON.stringify(previous) === JSON.stringify(props)) return;
    const reply = this.scope + key;
    if (this.replies.has(reply)) {
      this.warn("上次审批或答复结果未知，未自动重发。请核对会话状态。");
      return;
    }
    this.pending.set(key, props);
    void this.respond(kind, id, props)
      .then(async ([method, params]) => {
        if (
          this.isDisposed ||
          this.pending.get(key) !== props ||
          this.replies.has(reply)
        )
          return;
        this.replies.add(reply);
        const ok = await this.transport.request(method, {
          directory: this.directory,
          requestID: id,
          ...params,
        });
        if (ok !== true) throw new Error("答复未确认");
        if (!this.isDisposed && method === "permission.reply") {
          const callId =
            asString(asRecord(props.tool)?.callID) ?? asString(props.callID);
          if (callId) this.onPermission?.(callId, params.reply !== "reject");
        }
        this.finish(key);
      })
      .catch((error: unknown) => {
        const { outcome } = dispatchError(error);
        if (outcome === "not_sent" || outcome === "rejected") {
          this.replies.delete(reply);
          if (!this.pending.delete(key)) return;
          this.warn("审批或答复未送达，请重新连接并再次确认。");
          return;
        }
        if (!this.pending.delete(key)) return;
        this.settled.add(key);
        this.warn("无法确认审批或答复是否送达，请检查会话状态。未自动重发。");
      });
  }

  private async respond(
    kind: Kind,
    requestId: string,
    props: Data,
  ): Promise<[string, Data]> {
    const tool = asRecord(props.tool);
    if (kind === "permission") {
      const result = await interactionDomain(this.hooks).replyPermission?.(
        this.sessionId,
        {
          toolCallId:
            asString(tool?.callID) ?? asString(props.callID) ?? requestId,
          title:
            asString(props.title) ??
            asString(props.permission) ??
            "工具请求授权",
          sdkPermission: {
            requestId,
            sessionId: this.sessionId,
            operation: props.permission,
            callId: tool?.callID ?? props.callID,
            targets: props.patterns,
          },
          rawInput: {
            permission: props.permission,
            patterns: props.patterns,
            metadata: props.metadata,
          },
        },
        permissionOptions,
      );
      const selected = result?.outcome === "selected" ? result.optionId : null;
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
    );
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
