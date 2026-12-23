export type JsonObject = Record<string, unknown>;
export type JsonRpcId = number | string;

export function asObj(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

export function asStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}
