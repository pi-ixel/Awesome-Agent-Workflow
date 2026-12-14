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
