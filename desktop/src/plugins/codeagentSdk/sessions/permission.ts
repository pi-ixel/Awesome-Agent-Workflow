import { asRecord, asString } from "../../../shared/valueGuards.ts";

function isRuleSuggestion(value: unknown) {
  const suggestion = asRecord(value);
  return suggestion?.type === "addRules" && Array.isArray(suggestion.rules);
}

function approvalTargets(patterns: unknown, command: unknown) {
  if (command === undefined || !Array.isArray(patterns)) return patterns;
  const targets: readonly unknown[] = patterns;
  // Bash 事件的 patterns 为空，恢复清单则可能只含规则建议，两者都只核对命令。
  // 旧版同时给出目标和命令时，两者必须全部通过目标检查。
  return targets.every(isRuleSuggestion) ? [command] : [...targets, command];
}

/** 把同一条 SDK 审批的事件或清单条目转换为会话审批输入。 */
export function sdkPermissionTool(
  props: Readonly<Record<string, unknown>>,
  sessionId: string,
  requestId: string,
) {
  const nestedCallId = asRecord(props.tool)?.callID;
  const hasConflictingCallId =
    nestedCallId !== undefined &&
    props.callID !== undefined &&
    nestedCallId !== props.callID;
  const operation = asString(props.permission);
  const isBash = operation?.trim().toLowerCase() === "bash";
  const metadata = asRecord(props.metadata);
  const command = isBash ? metadata?.command : undefined;
  const patterns = props.patterns;
  return {
    toolCallId: asString(nestedCallId) ?? asString(props.callID) ?? requestId,
    title: asString(props.title) ?? operation ?? "工具请求授权",
    ...(isBash && { kind: "execute" }),
    sdkPermission: {
      requestId,
      sessionId,
      operation: props.permission,
      callId: nestedCallId === undefined ? props.callID : nestedCallId,
      requiresConfirmation:
        hasConflictingCallId ||
        (metadata?.is_danger !== undefined && metadata.is_danger !== false),
      targets: approvalTargets(patterns, command),
    },
    rawInput: {
      permission: props.permission,
      patterns,
      metadata: props.metadata,
      ...(typeof command === "string" && { command }),
    },
  };
}
