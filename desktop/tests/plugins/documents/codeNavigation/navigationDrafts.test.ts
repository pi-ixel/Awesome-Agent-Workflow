import { describe, expect, it, vi } from "vitest";
import { codeOptions } from "../../../../src/shared/codeOptions.ts";
import {
  withDrafts,
  type NavigationDraft,
} from "../../../../src/plugins/host/filesystem/navigationDrafts.ts";
import { navigationForGrant } from "../../../../src/plugins/host/filesystem/codeNavigation.ts";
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
    source: (op: string, path: string) =>
      call("code_navigation", { input: { op, path, source: "private source" } }),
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
  it("Mapper 可见声明只接受本工作区和本视图的映射，不发普通导航请求", async () => {
    const input: Record<string, unknown>[] = [];
    const path = project + "/src/main/resources/mapper/SysUser.xml";
    const visible = { start: { line: 1, character: 0 }, end: { line: 8, character: 0 } };
    const call: NativeInvoke = <T>(...args: Parameters<NativeInvoke>) => {
      const { input: row } = args[1] as { input: Record<string, unknown> };
      input.push(row);
      return Promise.resolve({ view: "m1", epoch: 7, complete: true, items: [] } as T);
    };
    const host = withDrafts(call, project, pair, () => undefined, () => true);
    const grant = navigationForGrant(project, pair.session, () => true, host);
    await grant.mapperOrigins("m1", path, "<mapper/>", visible);
    expect(input).toEqual([{
      op: "mapperOrigins", root: project, session: pair.session,
      view: "m1", path, source: "<mapper/>", visible,
    }]);
    await expect(grant.mapperOrigins("m2", path, "", visible)).rejects.toThrow();
    await expect(grant.mapperOrigins("m1", path, "", visible, 8)).rejects.toThrow();
    const pending = grant.mapperOrigins("m1", path, "", visible, 7);
    grant.invalidate();
    await expect(pending).rejects.toThrow();
    const n = input.length;
    await expect(grant.mapperOrigins("m1", "D:/linked/Other.java", "", visible)).rejects.toThrow();
    expect(input).toHaveLength(n);
  });
  it("仅主根内的映射文件跟随 Java 开关，其他 XML 保留原开关行为", async () => {
    const previous = codeOptions.read().mask;
    const detach = codeOptions.attach({
      run: (_, mask) => Promise.resolve({
        allowed: false, supported: true, mask: mask ?? previous, loaded: 0, files: 0, stats: null, used: 0,
      }),
      queries: () => [],
      rebuild: () => Promise.resolve({ complete: true, indexed: 0 }),
    });
    const file = project + "/src/main/resources/mapper/Person.xml";
    try {
      for (const mask of [1, 2]) {
        await codeOptions.run("flags", mask);
        expect(codeOptions.allows(file, project)).toBe(mask === 1);
        for (const path of [project + "/pom.xml", project + "/theme.xml", project + "/src/main/resources/mapper/pom.xml"])
          expect(codeOptions.allows(path, project)).toBe(mask === 2);
      }
    } finally {
      await codeOptions.run("flags", previous);
      detach();
    }
  });
  it("Mapper XML 仅允许主根的 Java 映射草稿、定义和文件结构，撤权后不交付", async () => {
    const state = codeOptions.read();
    const read = vi.spyOn(codeOptions, "read");
    const t = fixture();
    const main = draft("D:\\app\\ruoyi-system\\src\\main\\resources\\mapper\\system\\SysUserMapper.xml", 3);
    const test = draft("D:/app/src/test/resources/mapper/User.xml", 2);
    const other = [
      "D:/app/src/main/resources/other/Settings.xml",
      "D:/app/src/main/resources/mapper2/User.xml",
      "D:/linked/src/main/resources/mapper/User.xml",
      "D:/app-other/src/main/resources/mapper/User.xml",
      "D:/app/src/main/resources/mapper/cache#1.xml",
    ];
    try {
      read.mockReturnValue({ ...state, mask: 2 });
      t.edit(main, test, ...other.map((p) => draft(p, 1)));
      await expect(t.source("definition", main.path)).rejects.toThrow();
      expect(t.calls).toHaveLength(0);
      read.mockReturnValue({ ...state, mask: 1 });
      for (const file of [...other, "D:/app/src/main/resources/mapper/pom.xml"])
        await expect(t.source("definition", file)).rejects.toThrow();
      await expect(t.source("editor", main.path)).rejects.toThrow();
      expect(t.calls).toHaveLength(0);
      await expect(t.source("documentSymbol", test.path)).resolves.toBe("answer");
      expect(t.calls[0]).toMatchObject({ changes: [main, test] });
      const pending = t.source("definition", main.path);
      await Promise.resolve();
      expect(t.calls.map((item) => item.op)).toEqual(["drafts", "documentSymbol", "definition"]);
      t.revoke();
      await expect(pending).rejects.toThrow();
    } finally {
      read.mockRestore();
    }
  });
  it("请求在途时先关闭再开启同一语言也不交付旧回执", async () => {
    const state = codeOptions.read();
    const read = vi.spyOn(codeOptions, "read");
    try {
      const t = fixture();
      const pending = t.source("definition", "D:/app/Api.java");
      await Promise.resolve();
      expect(t.calls.map(c => c.op)).toEqual(["definition"]);
      read.mockReturnValue({ ...state, revision: state.revision + 2 });
      await expect(pending).rejects.toThrow();
    } finally {
      read.mockRestore();
    }
  });
  it("关闭语言后直接跳转、候选和大纲均不得发送原文，包括其他文件同步期间关闭", async () => {
    const state = codeOptions.read();
    const mask = vi.spyOn(codeOptions, "read");
    const t = fixture();
    const file = "D:/app/Controller.java";
    try {
      mask.mockReturnValue({ ...state, mask: 2 });
      for (const op of ["definition", "typeDefinition", "hover", "references", "outline"]) {
        await expect(t.source(op, file)).rejects.toThrow();
      }
      expect(t.calls).toEqual([]);
      mask.mockReturnValue({ ...state, mask: 3 });
      t.edit(draft("D:/app/Router.ts", 1));
      t.gate.mockImplementationOnce(() => {
        mask.mockReturnValue({ ...state, mask: 2 });
        return Promise.resolve();
      });
      await expect(t.source("definition", file)).rejects.toThrow();
      expect(t.calls.map(c => c.op)).toEqual(["drafts"]);
      expect(JSON.stringify(t.calls)).not.toContain("private source");
      await expect(t.source("definition", "D:/linked/test.ts")).resolves.toBe("answer");
    } finally {
      mask.mockRestore();
    }
  });
  it("语言开关变化同时释放相应源码和模型覆盖，不阻断其他语言", async () => {
    const state = codeOptions.read();
    const mask = vi.spyOn(codeOptions, "read");
    const t = fixture();
    const java = draft("D:/app/pom.xml", 1);
    const web = draft("D:/app/package.json", 1);
    const rust = draft("D:/app/Cargo.toml", 1);
    try {
      t.edit(java, web, rust, draft("D:/app/removed#1.rs", 1));
      mask.mockReturnValue({ ...state, mask: 3 });
      await t.query();
      expect(t.calls[0]).toMatchObject({ changes: [java, web] });
      mask.mockReturnValue({ ...state, mask: 1 });
      await t.query();
      expect(t.calls[2]).toMatchObject({ changes: [], alive: [java.docId] });
      mask.mockReturnValue({ ...state, mask: 4 });
      t.edit(java, web, rust);
      await t.query();
      expect(t.calls[4]).toMatchObject({ changes: [rust], alive: [rust.docId] });
    } finally {
      mask.mockRestore();
    }
  });
  it("无关或已删除的普通文档不参与语言请求，也不使在途响应失效", async () => {
    const t = fixture();
    const java = draft("D:/app/Api.java", 1);
    const notes = draft("D:/app/notes#1.md", 1);
    t.edit(java, notes, draft("D:/app/100%.txt", 1));
    const request = t.query();
    t.edit(java, draft(notes.path, 2));
    await expect(request).resolves.toBe("answer");
    expect(t.calls[0]).toMatchObject({ changes: [java], alive: [java.docId] });
    t.edit(java);
    await t.query();
    expect(t.calls.map(c => c.op)).toEqual(["drafts", "outline", "outline"]);
  });
  it("保留授权根内的声明、构建描述与前端配置，限制仅根配置的位置", async () => {
    const t = fixture();
    const sources = [
      "module/pom.xml", "pkg/Cargo.toml", "pkg/src/lib.rs", "a/App.vue",
      "a/t.ts", "a/t.tsx", "a/t.js", "a/t.jsx", "pkg/package.json",
      "pkg/.prettierrc", "pkg/.prettierrc.json", "tsconfig.json", "pnpm-workspace.yaml",
    ].map(name => draft("D:/app/" + name, 1));
    sources.push(draft("D:\\linked\\tsconfig.json", 1));
    t.edit(...sources, draft("D:/app/pkg/tsconfig.json", 1), draft("D:/app/package-lock.json", 1));
    await t.query();
    expect(t.calls[0]).toMatchObject({ changes: sources, alive: sources.map(d => d.docId) });
  });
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
