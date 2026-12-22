import { asObj, asStr, type JsonObject, type JsonRpcId } from "./json.ts";

type PermissionChoice = "allow_once" | "allow_always" | "reject";

const PERMISSION_OPTIONS = [
  { optionId: "allow_once", name: "本次允许", kind: "allow_once" },
  { optionId: "allow_always", name: "本会话允许", kind: "allow_always" },
  { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
] as const;

const DECLINED_ELICITATION = { action: "decline", content: null, _meta: null };

/** 客户端出错或没选允许一律按拒绝处理。 */
function permissionChoice(result: unknown, error: unknown): PermissionChoice {
  if (error !== undefined) return "reject";
  const optionId = asStr(asObj(asObj(result).outcome).optionId);
  return optionId === "allow_once" || optionId === "allow_always"
    ? optionId
    : "reject";
}

/** codex 的反向请求要转给客户端时的去向：权限弹窗或表单；`answer` 把客户端的应答换算成 codex 要的应答。 */
export type ClientAsk =
  | {
      readonly kind: "permission";
      readonly params: JsonObject;
      readonly answer: (result: unknown, error: unknown) => unknown;
    }
  | {
      readonly kind: "form";
      readonly params: JsonObject;
      readonly answer: (result: unknown, error: unknown) => unknown;
    };

/** 直接回给 codex 的应答：拒绝表单类请求，或不认识的请求。 */
export type DirectReply =
  | { readonly kind: "reply"; readonly result: unknown }
  | { readonly kind: "unsupported" };

function permission(
  threadId: string,
  toolCall: JsonObject,
  answer: (choice: PermissionChoice) => unknown,
  canPersist = true,
): ClientAsk {
  return {
    kind: "permission",
    params: {
      sessionId: threadId,
      toolCall,
      options: canPersist
        ? PERMISSION_OPTIONS
        : PERMISSION_OPTIONS.filter(({ kind }) => kind !== "allow_always"),
    },
    answer: (result, error) => answer(permissionChoice(result, error)),
  };
}

function form(
  threadId: string,
  message: string,
  requestedSchema: JsonObject,
  answer: (form: { action: string; content?: unknown }) => unknown,
): ClientAsk {
  return {
    kind: "form",
    params: { sessionId: threadId, mode: "form", message, requestedSchema },
    answer: (result, error) => {
      const action =
        error === undefined ? asStr(asObj(result).action) : undefined;
      return answer(
        action === "accept" || action === "decline"
          ? { action, content: asObj(result).content }
          : { action: "cancel" },
      );
    },
  };
}

/** codex request_user_input 的问题 → ACP 表单字段（有选项时给单选）。 */
function questionsToSchema(questions: unknown): JsonObject | undefined {
  if (!Array.isArray(questions) || questions.length === 0) return undefined;
  const properties: JsonObject = {};
  for (const raw of questions) {
    const q = asObj(raw);
    const id = asStr(q.id);
    if (!id) return undefined;
    const options = Array.isArray(q.options) ? q.options.map(asObj) : [];
    const choices = options.flatMap((option) => {
      const label = asStr(option.label);
      if (!label) return [];
      const description = asStr(option.description);
      return [
        { const: label, title: label, ...(description ? { description } : {}) },
      ];
    });
    properties[id] = {
      type: "string",
      title: asStr(q.header) ?? asStr(q.question) ?? id,
      ...(asStr(q.question) ? { description: asStr(q.question) } : {}),
      ...(choices.length > 0 && q.isOther !== true ? { oneOf: choices } : {}),
    };
  }
  return { type: "object", properties, required: Object.keys(properties) };
}

/** MCP 工具调用审批走权限弹窗；普通表单转成 ACP 表单；其余形式（链接、身份验证）拒绝。 */
function elicitation(
  upstreamId: JsonRpcId,
  threadId: string,
  params: JsonObject,
): ClientAsk | DirectReply {
  const meta = asObj(params._meta);
  if (meta.codex_approval_kind === "mcp_tool_call") {
    const tool = asStr(meta.tool_name) ?? "未知工具";
    const server = asStr(params.serverName);
    const canPersist =
      Array.isArray(meta.persist) && meta.persist.includes("session");
    return permission(
      threadId,
      {
        toolCallId: `elicitation-${String(upstreamId)}`,
        title: server ? `${server} · ${tool}` : tool,
        kind: "other",
        rawInput: asObj(meta.tool_params),
      },
      (choice) =>
        choice === "reject"
          ? DECLINED_ELICITATION
          : {
              action: "accept",
              content: null,
              _meta:
                choice === "allow_always" && canPersist
                  ? { persist: "session" }
                  : null,
            },
      canPersist,
    );
  }
  const message = asStr(params.message);
  const schema = asObj(params.requestedSchema);
  if (params.mode === "form" && message && schema.type === "object") {
    return form(threadId, message, schema, (answer) => ({
      action: answer.action,
      content: answer.action === "accept" ? (answer.content ?? null) : null,
      _meta: null,
    }));
  }
  return { kind: "reply", result: DECLINED_ELICITATION };
}

/** 只留给人看的字段：去掉 threadId、turnId、itemId 这类内部编号和空值。 */
function pick(source: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(
    keys.flatMap((key) => (source[key] == null ? [] : [[key, source[key]]])),
  );
}

/** 改文件条目里的改动 → 每个文件的路径和差异。 */
function fileChanges(changes: unknown): JsonObject[] {
  return (Array.isArray(changes) ? changes : []).flatMap((raw) => {
    const change = pick(asObj(raw), ["path", "diff"]);
    return change.path === undefined ? [] : [change];
  });
}

/**
 * codex 发来的反向请求怎么处理。不认识的请求一律拒绝，绝不当成同意。
 * `pendingChanges` 是该审批所属的改文件条目里要做的改动（审批请求本身不带）。
 */
export function routeUpstreamRequest(
  upstreamId: JsonRpcId,
  method: string,
  params: JsonObject,
  pendingChanges?: unknown,
): ClientAsk | DirectReply {
  const threadId = asStr(params.threadId) ?? "";
  const itemId = asStr(params.itemId) ?? `approval-${String(upstreamId)}`;
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": {
      const isCmd = method === "item/commandExecution/requestApproval";
      const changes = fileChanges(pendingChanges);
      const rawInput = isCmd
        ? pick(params, ["command", "cwd", "reason"])
        : {
            ...pick(params, ["reason", "grantRoot"]),
            ...(changes.length > 0 ? { changes } : {}),
          };
      return permission(
        threadId,
        {
          toolCallId: itemId,
          title: isCmd
            ? (asStr(params.command) ?? "执行终端命令")
            : (asStr(params.reason) ?? "修改文件"),
          kind: isCmd ? "execute" : "edit",
          rawInput,
        },
        (choice) => ({
          decision:
            choice === "allow_once"
              ? "accept"
              : choice === "allow_always"
                ? "acceptForSession"
                : "decline",
        }),
      );
    }
    case "item/permissions/requestApproval": {
      // 沙箱外的网络或文件访问：允许时原样授予所申请的权限。
      const requested = asObj(params.permissions);
      const granted = Object.fromEntries(
        Object.entries(requested).filter(([, value]) => value != null),
      );
      return permission(
        threadId,
        {
          toolCallId: itemId,
          title: asStr(params.reason) ?? "申请沙箱外的访问权限",
          kind: "other",
          rawInput: requested,
        },
        (choice) =>
          choice === "reject"
            ? { permissions: {}, scope: "turn" }
            : {
                permissions: granted,
                scope: choice === "allow_always" ? "session" : "turn",
              },
      );
    }
    case "mcpServer/elicitation/request":
      return elicitation(upstreamId, threadId, params);
    case "item/tool/requestUserInput": {
      const schema = questionsToSchema(params.questions);
      if (!schema) return { kind: "unsupported" };
      return form(threadId, "请回答以下问题", schema, (answer) => {
        const content = asObj(answer.content);
        const answers: JsonObject = {};
        if (answer.action === "accept")
          for (const [id, value] of Object.entries(content))
            if (typeof value === "string" && value)
              answers[id] = { answers: [value] };
        return { answers };
      });
    }
    default:
      return { kind: "unsupported" };
  }
}
