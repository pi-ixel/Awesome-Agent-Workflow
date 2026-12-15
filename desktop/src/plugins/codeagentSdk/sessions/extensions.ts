import type {
  SessionExtensions,
  SessionContext,
  SessionFileDiff,
} from "../../agentRuntime/service.ts";
import { RuntimeDispatchError } from "../../agentRuntime/service.ts";
import {
  asRecord,
  asString,
  asNumber,
  asBoolean,
} from "../../../shared/valueGuards.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import { rows, updatedAt } from "./sessionMessages.ts";
import type { SdkTransport } from "./transport.ts";

export const recoveryError =
  "CodeAgent 会话结果未知，请重新连接并核对历史。未自动重发。";

export function dispatchError(error: unknown): RuntimeDispatchError {
  if (error instanceof RuntimeDispatchError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  for (const outcome of ["not_sent", "rejected", "unsupported"] as const) {
    const prefix = "SDK_" + outcome.toUpperCase() + " ";
    if (reason.startsWith(prefix))
      return new RuntimeDispatchError(
        outcome,
        redactText(
          reason.slice(prefix.length).replace(/^SDK_DISCONNECTED /, ""),
        ),
      );
  }
  if (/^SDK_UNKNOWN CodeAgent HTTP 5\d\d$/.test(reason))
    return new RuntimeDispatchError(
      "unknown",
      reason.slice(12) +
        "，本机服务已响应，请检查模型网关、代理和证书。未自动重发。",
    );
  return new RuntimeDispatchError("unknown", recoveryError);
}

export function readContext(sessionID: string, raw: unknown): SessionContext {
  const info = asRecord(raw);
  if (!info || (info.session_id && info.session_id !== sessionID))
    throw new Error("CodeAgent 返回的上下文与当前会话不匹配");
  const budget = asRecord(info.token_budget);
  return {
    used: asNumber(budget?.used),
    capacity: asNumber(budget?.available),
    percentage: asNumber(budget?.percentage),
    canSummarize: asBoolean(asRecord(info.compact)?.available),
    summary: asString(info.summary),
    attachments: rows(info.attachments ?? []).flatMap((file) =>
      typeof file.type === "string"
        ? [
            {
              type: file.type,
              path: asString(file.path) ?? undefined,
              uri: asString(file.uri) ?? undefined,
            },
          ]
        : [],
    ),
  };
}

function fileDiff(value: unknown): SessionFileDiff[] {
  return rows(value).map((row) => {
    const { file, status } = row;
    if (
      typeof file !== "string" ||
      !(
        status === "added" ||
        status === "deleted" ||
        status === "modified" ||
        status === "renamed" ||
        status === "untracked"
      )
    )
      throw new Error("CodeAgent 返回了无法识别的文件变更");
    return {
      file,
      status,
      patch: asString(row.patch) ?? undefined,
      additions: asNumber(row.additions) ?? undefined,
      deletions: asNumber(row.deletions) ?? undefined,
    };
  });
}

export type SessionEdit = "summarize" | "revert";

type Scope = {
  directory: string;
  sessionID: string;
  workspaceId: string | null;
  assertCurrent: () => void;
  allowsCommand: (name: string) => boolean;
  runCommand: SessionExtensions["command"];
  write: (action: () => Promise<SessionEdit>) => Promise<void>;
};

/** 仅暴露明确定义的会话操作，调用参数不能带入其他会话或应用配置。 */
export function sessionExtensions(
  transport: SdkTransport,
  scope: Scope,
  hasCommands: () => boolean,
): SessionExtensions {
  const { directory, sessionID } = scope;
  const read = async (method: string, params: Record<string, unknown>) => {
    scope.assertCurrent();
    const result = await transport.request(method, params);
    scope.assertCurrent();
    return result;
  };
  return {
    capabilities: {
      context: true,
      diff: true,
      children: true,
      get command() {
        return hasCommands();
      },
      summarize: true,
      revert: true,
    },
    context: async () =>
      readContext(
        sessionID,
        await read("session.context", { directory, sessionID }),
      ),
    // #704 中 diff 仅接收会话和消息标识，不能携带 directory。
    diff: async (messageID) =>
      fileDiff(
        await read("session.diff", {
          sessionID,
          ...(messageID && { messageID }),
        }),
      ),
    children: async () =>
      rows(await read("session.children", { sessionID, directory })).flatMap(
        (entry) => {
          const id = asString(entry.id);
          const cwd = asString(entry.directory);
          if (
            !id ||
            id === sessionID ||
            entry.parentID !== sessionID ||
            !cwd ||
            pathKey(cwd) !== pathKey(directory) ||
            (scope.workspaceId && entry.workspaceID !== scope.workspaceId)
          )
            return [];
          return [
            {
              sessionId: id,
              title: asString(entry.title),
              updatedAt: updatedAt(entry),
            },
          ];
        },
      ),
    command: async (input) => {
      scope.assertCurrent();
      if (!scope.allowsCommand(input.name))
        throw new RuntimeDispatchError("unsupported", "未发现该命令");
      return scope.runCommand(input);
    },
    summarize: async ({ providerId, modelId }) => {
      scope.assertCurrent();
      if (!providerId.trim() || !modelId.trim())
        throw new RuntimeDispatchError("not_sent", "压缩会话需要指定模型");
      await scope.write(async () => {
        const ok = await transport.request("session.summarize", {
          directory,
          sessionID,
          providerID: providerId,
          modelID: modelId,
          auto: false,
        });
        if (ok === false)
          throw new RuntimeDispatchError(
            "rejected",
            "CodeAgent 拒绝压缩当前会话",
          );
        if (ok !== true)
          throw new RuntimeDispatchError("unknown", recoveryError);
        return "summarize";
      });
    },
    revert: async (input) => {
      scope.assertCurrent();
      if (!input.messageId.trim() || input.confirmedFileChanges !== true)
        throw new RuntimeDispatchError(
          "not_sent",
          "请先确认要回退的消息及文件影响",
        );
      await scope.write(async () => {
        const result = asRecord(
          await transport.request("session.revert", {
            directory,
            sessionID,
            messageID: input.messageId,
            ...(input.partId && { partID: input.partId }),
          }),
        );
        const target = asRecord(result?.revert);
        if (
          result?.id !== sessionID ||
          target?.messageID !== input.messageId ||
          (input.partId && target.partID !== input.partId)
        )
          throw new RuntimeDispatchError("unknown", recoveryError);
        return "revert";
      });
    },
  };
}
