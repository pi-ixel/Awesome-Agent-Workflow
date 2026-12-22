import { asObj, asStr } from "./json.ts";

export interface CodexEffort {
  readonly value: string;
  readonly description?: string;
}

/** codex `model/list` 里的一个模型：可选的推理强度和默认档位都按模型给出。 */
export interface CodexModel {
  readonly modelId: string;
  readonly name: string;
  readonly description?: string;
  readonly efforts: readonly CodexEffort[];
  readonly defaultEffort?: string;
}

export interface CodexModelCatalog {
  readonly models: readonly CodexModel[];
  readonly defaultModel?: string;
}

export const EMPTY_CATALOG: CodexModelCatalog = { models: [] };

export function parseModelList(raw: unknown): CodexModelCatalog {
  const obj = asObj(raw);
  const items = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : [];
  const models: CodexModel[] = [];
  let defaultModel: string | undefined;
  for (const item of items) {
    const m = asObj(item);
    const modelId = asStr(m.id) ?? asStr(m.model);
    if (!modelId || m.hidden === true) continue;
    const efforts = (
      Array.isArray(m.supportedReasoningEfforts)
        ? m.supportedReasoningEfforts
        : []
    ).flatMap((entry): CodexEffort[] => {
      const e = asObj(entry);
      const value = asStr(e.reasoningEffort) ?? asStr(entry);
      if (!value) return [];
      const description = asStr(e.description);
      return [description ? { value, description } : { value }];
    });
    const defaultEffort = asStr(m.defaultReasoningEffort);
    const description = asStr(m.description);
    models.push({
      modelId,
      name: asStr(m.displayName) ?? asStr(m.name) ?? modelId,
      ...(description ? { description } : {}),
      efforts,
      ...(defaultEffort && efforts.some((e) => e.value === defaultEffort)
        ? { defaultEffort }
        : {}),
    });
    if (m.isDefault === true) defaultModel = modelId;
  }
  return { models, defaultModel: defaultModel ?? models[0]?.modelId };
}

export function findModel(
  catalog: CodexModelCatalog,
  modelId: string | undefined,
) {
  return modelId
    ? catalog.models.find((model) => model.modelId === modelId)
    : undefined;
}

/** 换模型后沿用原档位；新模型不支持时改用它的默认档位。 */
export function effortFor(
  model: CodexModel | undefined,
  current: string | undefined,
) {
  if (!model) return current;
  if (current && model.efforts.some((e) => e.value === current)) return current;
  return model.defaultEffort ?? model.efforts[0]?.value;
}

export function availableModels(catalog: CodexModelCatalog) {
  return catalog.models.map(({ modelId, name, description }) => ({
    modelId,
    name,
    ...(description ? { description } : {}),
  }));
}

/** 推理强度的档位跟着当前模型走；档位名由界面统一翻成中文，这里只给 codex 原值。 */
export function effortConfigOptions(
  model: CodexModel | undefined,
  effort: string | undefined,
) {
  if (!model || !effort || model.efforts.length === 0) return [];
  return [
    {
      id: "reasoning_effort",
      name: "思考强度",
      category: "thought_level",
      type: "select",
      currentValue: effort,
      options: model.efforts.map(({ value, description }) => ({
        value,
        name: value,
        ...(description ? { description } : {}),
      })),
    },
  ];
}
