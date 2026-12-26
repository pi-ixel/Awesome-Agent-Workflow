import { describe, expect, it, vi } from "vitest";
import {
  withDrafts,
  type NavigationDraft,
} from "../../../../src/plugins/host/filesystem/navigationDrafts.ts";
import type { NativeInvoke } from "../../../../src/plugins/host/adapters/invoke.ts";

const project = "D:/app";
const pair = { root: project, session: "ticket-1", related: ["D:/linked"] };
const draft = (path: string, version: number): NavigationDraft => ({
  path,
  docId: path + "/a",
  bufferVersion: version,
  text: "class Draft" + version + " {}",
});
function fixture() {
  const calls: Record<string, unknown>[] = [];
  let docs: NavigationDraft[] = [];
  let active = true;
  let fail = false;
  const gate = vi.fn(() => Promise.resolve());
  const host: NativeInvoke = async <T>(...args: Parameters<NativeInvoke>) => {
    const input =
      args[1] && "input" in args[1]
        ? (args[1].input as Record<string, unknown>)
        : {};
    calls.push(input);
    if (input.op === "drafts") {
      await gate();
      if (fail) throw Error("无法同步");
      return input.revision as T;
    }
    return "answer" as T;
  };
  const call = withDrafts(
    host,
    project,
    pair,
    () => () => docs,
    () => active,
  );
  return {
    calls,
    gate,
    query: () => call("code_navigation", { input: { op: "outline" } }),
    edit: (...items: NavigationDraft[]) => {
      docs = items;
    },
    revoke: () => {
      active = false;
    },
    fail: (value: boolean) => {
      fail = value;
    },
  };
}
describe("项目草稿同步", () => {
  it("只发送本项目和已授权关联目录内的增量，保存后清除覆盖", async () => {
    const t = fixture();
    const a = draft("D:/app/Api.java", 1),
      b = draft("D:/linked/Impl.java", 1);
    t.edit(a, b, draft("D:/app-other/token.txt", 1));
    await t.query();
    expect(t.calls[0]).toMatchObject({
      op: "drafts",
      revision: 1,
      changes: [a, b],
      alive: [a.docId, b.docId],
    });
    await t.query();
    expect(t.calls.map((c) => c.op)).toEqual(["drafts", "outline", "outline"]);
    t.edit(b);
    await t.query();
    expect(t.calls[3]).toMatchObject({
      op: "drafts",
      revision: 2,
      changes: [],
      alive: [b.docId],
    });
  });
  it("合并等待中的编辑，所有查询都必须等最新版本确认", async () => {
    const t = fixture();
    t.edit(draft("D:/app/Api.java", 1));
    t.gate.mockImplementationOnce(async () => {
      await Promise.resolve();
      t.edit(draft("D:/app/Api.java", 2));
    });
    await Promise.all([t.query(), t.query()]);
    expect(t.calls.map((c) => c.op)).toEqual([
      "drafts",
      "drafts",
      "outline",
      "outline",
    ]);
    expect(t.calls[1]).toMatchObject({ changes: [{ bufferVersion: 2 }] });
  });
  it("拒绝旧项目回执并在丢失回执后完整重发", async () => {
    const t = fixture();
    t.edit(draft("D:/app/Api.java", 1));
    t.fail(true);
    await expect(t.query()).rejects.toThrow("无法同步");
    t.fail(false);
    t.edit();
    await t.query();
    expect(t.calls[1]).toMatchObject({ revision: 2, alive: [], changes: [] });
    t.edit(draft("D:/app/Api.java", 3));
    const task = t.query();
    t.revoke();
    await expect(task).rejects.toThrow("项目或草稿已变化");
    expect(t.calls.map((c) => c.op)).toEqual([
      "drafts",
      "drafts",
      "outline",
      "drafts",
    ]);
  });
});
