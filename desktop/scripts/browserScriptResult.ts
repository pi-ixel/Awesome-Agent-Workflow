export function parseBrowserScriptResult<T>(raw: unknown): T {
  let value = raw;
  if (typeof value === "string") value = JSON.parse(value);
  if (value && typeof value === "object" && "result" in value) {
    value = value.result;
  }
  if (typeof value === "string") value = JSON.parse(value);
  return value as T;
}
