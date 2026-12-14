import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
import { rows } from "./sessionMessages.ts";

export function sdkModels(value: unknown, currentModelId: string | null) {
  const all = asRecord(value)?.all;
  if (!Array.isArray(all)) return null;
  return {
    currentModelId,
    availableModels: rows(all).flatMap((provider) => {
      if (!asString(provider.id)) return [];
      return Object.entries(asRecord(provider.models) ?? {}).map(
        ([id, model]) => ({
          modelId: String(provider.id) + "/" + id,
          name: asString(asRecord(model)?.name) ?? id,
        }),
      );
    }),
  };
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
