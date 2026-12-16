import { asRecord, asString } from "../../../shared/valueGuards.ts";

import type { SessionConfigOption } from "./configurationTypes.ts";

export function parseConfigOptions(
  raw: unknown,
): readonly SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value) => {
    const entry = asRecord(value);
    if (!entry || entry.type !== "select") return [];
    const id = asString(entry.id),
      name = asString(entry.name),
      currentValue = asString(entry.currentValue);
    if (!id || !name || currentValue === null || !Array.isArray(entry.options))
      return [];
    const flat = entry.options.flatMap((item: unknown) => {
      const group = asRecord(item);
      return group && Array.isArray(group.options)
        ? (group.options as unknown[])
        : [item];
    });
    const options = flat.flatMap((item: unknown) => {
      const option = asRecord(item);
      const value = option && asString(option.value),
        label = option && asString(option.name);
      return value && label
        ? [
            {
              value,
              name: label,
              ...(typeof option?.description === "string"
                ? { description: option.description }
                : {}),
            },
          ]
        : [];
    });
    return [
      { id, name, currentValue, category: asString(entry.category), options },
    ];
  });
}

export { configModels, configModes } from "../../agentRuntime/service.ts";
