import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
import { rows } from "./messagePage.ts";
import type { SdkTransport } from "./transport.ts";

export function sdkReplyModel(
  info: Record<string, unknown>,
): string | undefined {
  const provider = asString(info.providerID)?.trim();
  const model = asString(info.modelID)?.trim();
  return provider && model ? provider + "/" + model : undefined;
}

export function sdkSessionModel(raw: unknown) {
  const model = asRecord(raw);
  const provider = asString(model?.providerID)?.trim();
  const id = asString(model?.id ?? model?.modelID)?.trim();
  return provider && id ? provider + "/" + id : null;
}

export function isMainReply(info: Readonly<Record<string, unknown>>) {
  return (
    info.role === "assistant" &&
    !info.summary &&
    !info.parentSessionID &&
    !info.subagent &&
    info.agent !== "compaction"
  );
}

/** 只接受本会话已完成的主回复。中间的工具调用和失败消息不改变下次发送。 */
export function historyModel(
  entries: readonly Readonly<Record<string, unknown>>[],
) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const info = asRecord(entries[i]?.info);
    if (!info) continue;
    if (!isMainReply(info) || info.error) continue;
    if (
      info.finish === "end_turn" ||
      info.finish === "stop" ||
      info.finish === "length" ||
      (!info.finish && typeof asRecord(info.time)?.completed === "number")
    )
      return sdkReplyModel(info);
  }
}

export function sdkModels(
  value: unknown,
  currentModelId: string | null,
  configured?: string | null,
) {
  const result = asRecord(value);
  if (!Array.isArray(result?.providers)) return null;
  const availableModels = [];
  for (const entry of result.providers) {
    const provider = asRecord(entry);
    const id = asString(provider?.id)?.trim();
    const models = asRecord(provider?.models);
    if (!id || !models) return null;
    for (const [key, description] of Object.entries(models)) {
      const data = asRecord(description);
      if (!data || !key.trim()) return null;
      const limit = data.max_context_tokens;
      availableModels.push({
        ...(typeof limit === "number" &&
        Number.isSafeInteger(limit) &&
        limit > 0
          ? { maxContextTokens: limit }
          : {}),
        modelId: id + "/" + key,
        name:
          asString(data.display_name)?.trim() ||
          asString(data.name)?.trim() ||
          key,
      });
    }
  }
  if (!currentModelId && configured) {
    const matches = availableModels.filter(
      ({ modelId }) =>
        modelId === configured ||
        modelId.slice(modelId.indexOf("/") + 1) === configured,
    );
    if (matches.length === 1) currentModelId = matches[0]!.modelId;
    else if (matches.length > 1) {
      const chat = asString(asRecord(result.default)?.chat);
      currentModelId =
        matches.find((m) => m.modelId === chat + "/" + configured)?.modelId ??
        null;
    }
  }
  return { currentModelId, availableModels };
}

/** 配置含敏感项，读取后只保留模型标识。缺省时不凭提供商或第一个候选猜测。 */
export async function readProjectModels(
  transport: SdkTransport,
  directory: string,
  remembered?: string | null,
) {
  const [raw, configured] = await Promise.all([
    transport.request("config.providers", { directory }),
    transport
      .request("config.get", { directory })
      .catch(() => null)
      .then(async (project) => {
        const name = (config: unknown) => {
          const model = asRecord(config)?.model;
          return asString(model)?.trim() || sdkSessionModel(model);
        };
        return (
          name(project) ||
          name(await transport.request("global.config.get", {}))
        );
      })
      .catch(() => null),
  ]);
  const models = sdkModels(raw, null, configured);
  if (!models) throw new Error("模型清单格式无效");
  if (
    !models.currentModelId &&
    remembered &&
    models.availableModels.some((m) => m.modelId === remembered)
  )
    models.currentModelId = remembered;
  return models;
}

export function sdkCommands(value: unknown) {
  return rows(value).flatMap((command) =>
    typeof command.name === "string"
      ? [
          {
            name: command.name,
            description: asString(command.description),
            inputHint: Array.isArray(command.hints)
              ? command.hints.join(" ")
              : null,
          },
        ]
      : [],
  );
}

export function sdkParts(
  blocks: Exclude<Parameters<SessionPort["prompt"]>[0], string>,
) {
  return blocks.map((block) => {
    if (block.type === "text" && typeof block.text === "string")
      return { type: "text", text: block.text };
    if (
      block.type === "image" &&
      typeof block.data === "string" &&
      typeof block.mimeType === "string" &&
      /^image\/[\w+.-]+$/.test(block.mimeType)
    ) {
      return {
        type: "file",
        mime: block.mimeType,
        url: "data:" + block.mimeType + ";base64," + block.data,
      };
    }
    if (block.type === "resource_link" && typeof block.uri === "string") {
      return {
        type: "file",
        mime: asString(block.mimeType) ?? "application/octet-stream",
        filename: asString(block.name) ?? undefined,
        url: block.uri,
      };
    }
    throw new Error("CodeAgent SDK 无法发送该类型的附件");
  });
}
