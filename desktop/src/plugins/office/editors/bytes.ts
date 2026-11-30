import type { OfficeSnapshot } from "../../../contracts/office/types.ts";

export function fileBytes(
  snapshot: OfficeSnapshot,
  field: string,
): Uint8Array<ArrayBuffer> {
  const data = snapshot[field];
  if (typeof data !== "string")
    throw new Error("旧编辑格式的草稿，可先另存以保留更改");
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}

export function base64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(parts.join(""));
}
