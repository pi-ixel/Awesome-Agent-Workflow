// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createTestDocuments, documentFileHost } from "../../../helpers/documents.ts";
import { readSmallSnapshot } from "../../../../src/plugins/documents/search/textLocation.ts";

const file = "D:/workspace/src/Main.java";
const source = "\uFEFFclass 用户 {}\r\n";
const bytes = new TextEncoder().encode(source);
const whole = {
  bytes: bytes.length,
  offset: 0,
  content: btoa(String.fromCharCode(...bytes)),
  version: "before",
  dirty: false,
  edits: [],
};

function fixture(first: typeof whole, later = first) {
  const preview = vi.fn(() => Promise.resolve({
    kind: "text" as const, content: source, bytes: bytes.length, mime: "text/plain",
  }));
  const textWindow = vi.fn(() => Promise.resolve(later)).mockResolvedValueOnce(first);
  const docs = createTestDocuments({ ...documentFileHost, preview, textWindow });
  return { docs, preview, read: () => readSmallSnapshot(docs, file, () => true, true) };
}

it("完整目标保留 BOM、中文与 CRLF，跳转前磁盘版本变化则丢弃", async () => {
  const ok = fixture(whole);
  const changed = fixture(whole, { ...whole, version: "after" });
  try {
    expect(await ok.read()).toEqual({ text: source, version: "before" });
    expect(ok.preview).not.toHaveBeenCalled();
    expect(await changed.read()).toBeNull();
    expect(changed.preview).not.toHaveBeenCalled();
  } finally {
    ok.docs.dispose();
    changed.docs.dispose();
  }
});

it("旧宿主只返回前缀时重读全文，二进制和无效编码不能用于跳转", async () => {
  const short = fixture({ ...whole, content: btoa("prefix") });
  const binary = fixture({ ...whole, bytes: 1, content: btoa("\0") });
  const invalid = fixture({ ...whole, bytes: 1, content: btoa("\xff") });
  try {
    expect(await short.read()).toEqual({ text: source, version: "before" });
    expect(short.preview).toHaveBeenCalledOnce();
    for (const item of [binary, invalid]) {
      expect(await item.read()).toBeNull();
      expect(item.preview).not.toHaveBeenCalled();
    }
  } finally {
    short.docs.dispose();
    binary.docs.dispose();
    invalid.docs.dispose();
  }
});
