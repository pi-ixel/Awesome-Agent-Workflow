export type Fields = Record<string, unknown>;
export function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}
export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
export const str = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;
export const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
export function instant(value: unknown) {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}
export function messages(state: Fields) {
  const seen = new Set<string>();
  const all = [
    ...list(state.compressed_msgs).flatMap((b) => list(fields(b).messages)),
    ...list(state.messages),
  ];
  return all.map(fields).filter((m) => {
    const props = fields(m.additional_properties);
    if (
      props._continuation ||
      "_chrys_kind" in props ||
      !["user", "assistant", "tool"].includes(String(m.role))
    )
      return false;
    const id =
      str(props._chrys_analytics_item_id) ?? str(props._chrys_message_id);
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
export function argumentPath(args: unknown) {
  if (typeof args === "string") {
    try {
      args = JSON.parse(args) as unknown;
    } catch {
      return undefined;
    }
  }
  return str(fields(args).path);
}
