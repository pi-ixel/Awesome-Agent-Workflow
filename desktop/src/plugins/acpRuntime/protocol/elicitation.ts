import {
  parseElicitationForm,
  type ElicitationForm,
} from "../../../contracts/acp/elicitation.ts";
import { asRecord } from "../../../shared/valueGuards.ts";

export function parseRuntimeElicitationForm(
  params: Readonly<Record<string, unknown>>,
  agentId: string | undefined,
  supportsCustomAnswers = false,
): ElicitationForm | null {
  // A server request cannot grant itself permission to accept schema-external answers.
  const input = {
    ...params,
    customAnswerField: undefined,
    customAnswerFields: undefined,
  };
  const form = parseElicitationForm(
    agentId === "codeagent" || supportsCustomAnswers
      ? normalizeCodeAgentForm(input)
      : input,
  );
  if (!form || form.customAnswerField || form.customAnswerFields) return form;
  if (!supportsCustomAnswers) return form;
  const fields = Object.entries(form.requestedSchema.properties);
  if (fields.length > 1 || fields[0]?.[1].type === "array") {
    const names = fields
      .filter(
        ([, field]) =>
          (field.type === "string" || field.type === "array") &&
          fieldOptions(field)?.length,
      )
      .map(([name]) => name);
    return names.length ? { ...form, customAnswerFields: names } : form;
  }
  const choice = fields[0];
  if (fields.length !== 1 || !choice || choice[1].type !== "string")
    return form;
  return fieldOptions(choice[1])?.length
    ? { ...form, customAnswerField: choice[0] }
    : form;
}

/** CodeAgent presents question text in the field description and option descriptions in titles. */
function normalizeCodeAgentForm(
  params: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if ("url" in params) return params;
  const schema = asRecord(params.requestedSchema);
  if (!schema) return params;
  const form = params.mode === undefined ? { ...params, mode: "form" } : params;
  if (params.mode !== undefined && params.mode !== "form") return form;
  const properties = asRecord(schema.properties);
  if (
    properties &&
    (Object.keys(properties).length > 1 ||
      asRecord(properties.field)?.type === "array") &&
    typeof params.message === "string" &&
    /^answer questions\??$/i.test(params.message.trim())
  ) {
    const normalized = Object.fromEntries(
      Object.entries(properties).map(([key, raw]) => {
        const field = asRecord(raw);
        if (
          !field ||
          typeof field.description !== "string" ||
          !field.description.trim()
        )
          return [key, raw];
        const source = field.type === "array" ? asRecord(field.items) : field;
        const choiceKey = field.type === "array" ? "anyOf" : "oneOf";
        const options = source?.[choiceKey];
        if (
          !Array.isArray(options) ||
          !options.length ||
          !options.every(
            (v) =>
              typeof asRecord(v)?.const === "string" &&
              typeof asRecord(v)?.title === "string",
          )
        )
          return [key, raw];
        const mapped = options.map((v) => {
          const option = asRecord(v)!;
          return { ...option, title: option.const, description: option.title };
        });
        return [
          key,
          {
            ...field,
            title: field.description,
            description: undefined,
            ...(field.type === "array"
              ? { items: { ...source, [choiceKey]: mapped } }
              : { [choiceKey]: mapped }),
          },
        ];
      }),
    );
    const customAnswerFields = Object.entries(normalized)
      .filter(([, value]) => {
        const f = asRecord(value);
        const source = f?.type === "array" ? asRecord(f.items) : f;
        return (
          (f?.type === "string" || f?.type === "array") &&
          (Array.isArray(source?.oneOf) ||
            Array.isArray(source?.anyOf) ||
            Array.isArray(source?.enum))
        );
      })
      .map(([key]) => key);
    return {
      ...form,
      message: "",
      customAnswerFields,
      requestedSchema: { ...schema, properties: normalized },
    };
  }
  const field = asRecord(properties?.field);
  if (
    Object.keys(properties ?? {}).length !== 1 ||
    field?.type !== "string" ||
    (field.title !== undefined &&
      !(
        typeof field.title === "string" && /^field$/i.test(field.title.trim())
      )) ||
    typeof field.description !== "string" ||
    !field.description.trim() ||
    !Array.isArray(field.oneOf) ||
    typeof params.message !== "string" ||
    !/^answer questions\??$/i.test(params.message.trim())
  )
    return form;
  const options = field.oneOf as unknown[];
  if (
    !options.length ||
    !options.every((value) => {
      const option = asRecord(value);
      return (
        option &&
        typeof option.const === "string" &&
        typeof option.title === "string"
      );
    })
  )
    return form;
  return {
    ...form,
    customAnswerField: "field",
    message: "",
    requestedSchema: {
      ...schema,
      properties: {
        ...properties,
        field: {
          ...field,
          title: field.description,
          description: undefined,
          oneOf: options.map((value) => {
            const option = asRecord(value)!;
            return {
              ...option,
              description: option.title,
              title: option.const,
            };
          }),
        },
      },
    },
  };
}

import { fieldOptions } from "../../agentRuntime/service.ts";
export {
  fieldOptions,
  formDefaults,
  validateForm,
  customAnswerDraftKey,
  customAnswerFieldDraftKey,
} from "../../agentRuntime/service.ts";
