import type { ModelInfo } from "../../../contracts/agent/session.ts";
import type { SessionConfigOption } from "./configurationTypes.ts";
export function configModels(config: readonly SessionConfigOption[]): {
  currentModelId: string;
  availableModels: readonly ModelInfo[];
} | null {
  const model = config.find((option) => option.category === "model");
  return model
    ? {
        currentModelId: model.currentValue,
        availableModels: model.options.map((option) => ({
          modelId: option.value,
          name: option.name,
          description: option.description,
        })),
      }
    : null;
}

export function configModes(config: readonly SessionConfigOption[]) {
  const mode = config.find((option) => option.category === "mode");
  return mode
    ? {
        currentModeId: mode.currentValue,
        availableModes: mode.options.map((option) => ({
          id: option.value,
          name: option.name,
          description: option.description,
        })),
      }
    : null;
}

/** 推理强度（ACP thought_level；Codex 早期写作 reasoning_effort）。 */
export interface ThoughtLevel {
  readonly configId: string;
  readonly current: string;
  readonly options: readonly { readonly value: string; readonly name: string }[];
}

export function configThoughtLevel(
  config: readonly SessionConfigOption[],
): ThoughtLevel | null {
  const level = config.find(
    (option) =>
      option.category === "thought_level" ||
      option.category === "reasoning_effort" ||
      option.id === "reasoning_effort",
  );
  return level && level.options.length > 1
    ? {
        configId: level.id,
        current: level.currentValue,
        options: level.options.map(({ value, name }) => ({ value, name })),
      }
    : null;
}
