// @vitest-environment jsdom

import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { navigationDigest } from "../../../../src/shared/navigationDigest.ts";
import { navigationScope } from "../../../../src/plugins/host/filesystem/codeNavigation.ts";
import { trailFor } from "../../../../src/plugins/documents/codeNavigation/navigationHistory.ts";
import {
  readQueries,
  saveQueries,
  restoreTrail,
  saveTrail,
} from "../../../../src/plugins/documents/codeNavigation/historyStorage.ts";
import type { DocumentsService } from "../../../../src/plugins/documents/service.ts";
const root = "D:/demo";
let nonce = 0;
async function bind(id = "S", project = root, agent = "A", dir = root) {
  const binding = navigationScope(<T>(_cmd: string, args?: unknown) => {
    const input = (args as { input: { op: string; path: string } }).input;
    return Promise.resolve((
      input.op === "location"
        ? input.path
        : { root: dir, session: String(++nonce) }
    ) as T);
  });
  binding.select({ id, agent, root: dir, project });
  await vi.waitFor(() =>
    expect(binding.getSnapshot()?.historyKey).toBeTruthy(),
  );
  return { grant: binding.getSnapshot()!, stop: () => binding.select() };
}
beforeEach(async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>(
    "node:crypto",
  );
  vi.stubGlobal("crypto", webcrypto);
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});
const src = "private source";
const make = async (name: string) => ({
  path: root + "/" + name,
  version: "v1",
  proof: await navigationDigest(src),
  scroll: { top: 32, left: 2 },
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
});
it("新授权恢复相同会话，跳过同版本内容变化与已删除位置，撤权后拒绝", async () => {
  const original = await bind();
  const [a, b, c, d] = await Promise.all(["a", "b", "c", "d"].map(make));
  const trail = trailFor(original.grant);
  trail.visit(a!, b!);
  trail.visit(b!, c!);
  trail.visit(c!, d!);
  original.stop();
  const next = await bind();
  const current = trailFor(next.grant);
  expect(current.temporary).not.toBe(trail.temporary);
  expect(current.can(d!.path, -1)).toBe(true);
  const storage = JSON.stringify(localStorage);
  expect(storage).not.toContain(src);
  expect(storage).not.toContain(root);
  const docs = {
    textWindow: () => Promise.resolve(({
      bytes: 14,
      version: "v1",
      content: btoa(src),
      dirty: false,
      offset: 0,
      edits: [],
    })),
    preview: (path: string) => {
      if (path === c!.path) return Promise.reject(Error("deleted"));
      return Promise.resolve({
        kind: "text",
        content: path === b!.path ? "changed source" : src,
      });
    },
  } as unknown as DocumentsService;
  const step = await current.seek(-1, docs, next.grant, () => true);
  expect(step?.target.path).toBe(a!.path);
  expect(step?.target.scroll?.top).toBe(32);
  next.stop();
  step!.commit(undefined);
  expect(current.current?.path).toBe(d!.path);
  expect(await current.seek(-1, docs, next.grant, () => true)).toBeUndefined();
});
it("隔离会话、项目、工作树和 Agent，过滤源码式查询、越界位置和未验证草稿", async () => {
  const { grant } = await bind();
  saveQueries(grant, [
    "a();",
    "/path",
    ...Array.from({ length: 60 }, (_, i) => "Api" + i),
  ]);
  expect(readQueries(grant)).toHaveLength(50);
  expect(readQueries(grant)[0]).toBe("Api0");
  const a = await make("a");
  saveTrail(
    grant,
    [{ ...a, proof: undefined }, { ...a, path: "D:/other/b" }, a],
    2,
  );
  expect(restoreTrail(grant)?.entries).toHaveLength(1);
  for (const other of [
    await bind("S2"),
    await bind("S", "D:/p"),
    await bind("S", root, "B"),
    await bind("S", root, "A", "D:/other"),
  ]) {
    expect(readQueries(other.grant)).toEqual([]);
    expect(restoreTrail(other.grant)).toBeUndefined();
  }
  const key = Object.keys(localStorage).find((k) => k.endsWith("/trail"))!;
  localStorage.setItem(
    key,
    JSON.stringify({ items: [{ ...a, path: "../other/b" }], at: 0 }),
  );
  expect(restoreTrail(grant)).toBeUndefined();
});
