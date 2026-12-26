import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestDocuments, documentFileHost } from "../../helpers/documents.ts";
import { navigationForGrant } from "../../../src/plugins/host/filesystem/codeNavigation.ts";
import { withDrafts } from "../../../src/plugins/host/filesystem/navigationDrafts.ts";
import { useEditorIntelligence } from "../../../src/plugins/documents/editor/intelligenceHost.ts";
import type { EditorRequest } from "../../../src/plugins/documents/editor/intelligence.ts";

const shortcuts = vi.hoisted(() => ({ enable: vi.fn(() => vi.fn()) }));
vi.mock("../../../src/plugins/workbench/service.ts", () => ({
  useWorkbenchShortcuts: () => shortcuts,
}));
const root = "C:/workspace";
const path = root + "/App.java";
const dispose = new Set<() => void>();
afterEach(() => {
  cleanup();
  for (const release of dispose) release();
  dispose.clear();
  vi.clearAllMocks();
});
function setup(operations = ["completion", "diagnostics", "codeActions"], first?: Promise<never>) {
  const documents = createTestDocuments({
    ...documentFileHost,
    saveText: () => Promise.resolve(),
  });
  dispose.add(documents.dispose);
  documents.editor.receive(path, "class App {}");
  const pair = { root, session: "grant" };
  const host = {
    current: true,
    epoch: 2,
    confirmed: true,
    stalled: false,
    nextCursor: null as string | null,
  };
  const calls: Record<string, unknown>[] = [];
  const call = withDrafts(
    async <T,>(_: string, args?: unknown) => {
      const { input } = args as { input: Record<string, unknown> };
      calls.push(input);
      if (input.op === "drafts") return input.revision as T;
      if (input.op === "editorCapabilities" && first) {
        const waiting = first;
        first = undefined;
        return waiting;
      }
      if (input.op === "editorCapabilities")
        return { operations, epoch: host.epoch } as T;
      if (input.op === "editorConfirm") return host.confirmed as T;
      if (["cancel", "invalidate", "editorCancel"].includes(String(input.op)))
        return undefined as T;
      if (host.stalled) return new Promise<T>(() => {});
      const { requestId, docId, bufferVersion } =
        input.request as EditorRequest;
      return {
        requestId,
        docId,
        bufferVersion,
        epoch: host.epoch,
        items: [],
        complete: !host.nextCursor,
        nextCursor: host.nextCursor,
      } as T;
    },
    root,
    pair,
    () => () =>
      documents.editor.unsaved().map((d) => documents.editor.snapshot(d.path)!),
    () => host.current,
  );
  const grant = navigationForGrant(root, pair.session, () => host.current, call);
  const request = (): EditorRequest => {
    const { docId, bufferVersion, text } = documents.editor.snapshot(path)!;
    return {
      path,
      requestId: "id",
      docId,
      bufferVersion,
      text,
      action: { op: "diagnostics", scope: "file" },
    };
  };
  let epoch: number | undefined;
  const hook = renderHook(
    (file: string) => useEditorIntelligence(documents, file, grant, epoch),
    { initialProps: path },
  );
  const confirm = (next: number | undefined) => {
    epoch = next;
    hook.rerender(path);
  };
  return { ...hook, calls, host, request, documents, grant, confirm };
}
it.each([true, false])("首探失效，仅对同一文档的新确认代次重取能力，大纲先返回 %s", async (early) => {
  let reject!: (reason: unknown) => void;
  const stalled = new Promise<never>((_, fail) => { reject = fail; });
  const { confirm, host, calls, result } = setup(["hover"], stalled);
  await waitFor(() => expect(calls).toHaveLength(1));
  host.epoch = 20;
  if (early) confirm(20);
  expect(calls).toHaveLength(1);
  await act(async () => {
    reject(new Error("stale"));
    await stalled.catch(() => {});
  });
  if (!early) {
    expect(calls).toHaveLength(1);
    expect(result.current).toBeUndefined();
    confirm(20);
  }
  await waitFor(() => expect(result.current?.operations).toEqual(["hover"]));
  confirm(undefined);
  confirm(20);
  confirm(21);
  expect(calls.map(c => c.op)).toEqual(["editorCapabilities", "editorCapabilities"]);
});
it("已撤权或宿主明确不支持时大纲不触发能力请求", async () => {
  const missing = setup([]);
  await waitFor(() => expect(missing.calls).toHaveLength(1));
  missing.confirm(2);
  expect(missing.calls).toHaveLength(1);
  expect(missing.result.current).toBeUndefined();
  missing.unmount();
  let reject!: (reason: unknown) => void;
  const stalled = new Promise<never>((_, fail) => { reject = fail; });
  const { confirm, host, calls, result } = setup(["hover"], stalled);
  await waitFor(() => expect(calls).toHaveLength(1));
  host.current = false;
  confirm(20);
  await act(async () => {
    reject(new Error("revoked"));
    await stalled.catch(() => {});
  });
  expect(result.current).toBeUndefined();
  expect(calls).toHaveLength(1);
});
it("仅在能力就绪后启用快捷键，输入不重建服务，草稿先于查询同步", async () => {
  const { calls, documents, result, rerender, request } = setup();
  expect(result.current).toBeUndefined();
  expect(shortcuts.enable).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current).toBeDefined());
  expect(shortcuts.enable).toHaveBeenCalledWith(
    "editor.completion",
    "editor.nextProblem",
    "editor.previousProblem",
    "editor.quickFix",
  );
  const provider = result.current!;
  documents.editor.edit(path, "class App { int x; }");
  rerender(path);
  expect(result.current).toBe(provider);
  const page = await provider.query(request(), new AbortController().signal);
  expect(calls.map((c) => c.op)).toEqual([
    "editorCapabilities",
    "drafts",
    "editor",
    "editorConfirm",
  ]);
  expect(calls[3]).toMatchObject({ root, session: "grant", path, id: "id", epoch: 2 });
  expect(calls[2]).toMatchObject({
    root,
    path,
    session: "grant",
    request: request(),
  });
  expect(page.current?.()).toBe(true);
  documents.editor.edit(path, "class App {}");
  expect(page.current?.()).toBe(false);
  rerender("C:/outside/App.java");
  expect(provider.current()).toBe(false);
  expect(shortcuts.enable.mock.results[0]!.value).toHaveBeenCalledOnce();
  expect(result.current).toBeUndefined();
  expect(calls).toHaveLength(4);
});
it("未声明的动作和失效授权不发查询", async () => {
  const { result, host, calls, request } = setup(["completion", "codeActions"]);
  await waitFor(() => expect(result.current).toBeDefined());
  expect(shortcuts.enable).toHaveBeenCalledWith("editor.completion");
  await expect(
    result.current!.query(request(), new AbortController().signal),
  ).rejects.toThrow();
  host.current = false;
  expect(result.current!.current()).toBe(false);
  expect(calls).toHaveLength(1);
});
it("替换导航监听不取消同一草稿的补全，工作区失效后不再可用", async () => {
  const { result, request, grant } = setup();
  await waitFor(() => expect(result.current).toBeDefined());
  const page = result.current!.query({
    ...request(),
    action: { op: "completion", position: { line: 0, character: 5 } },
  }, new AbortController().signal);
  grant.cancel();
  const completion = await page;
  expect(completion.current?.()).toBe(true);
  grant.invalidate();
  expect(completion.current?.()).toBe(false);
});
it("保存进度不作废同一版本的建议，实际基线更新后作废", async () => {
  const { result, request, documents } = setup();
  await waitFor(() => expect(result.current).toBeDefined());
  const editor = documents.editor;
  const release = editor.retain(path, root);
  editor.edit(path, "class App { int x; }");
  const provider = result.current!;
  const page = await provider.query(request(), new AbortController().signal);
  const saving = editor.save(path);
  expect(editor.snapshot(path)?.saving).toBe(true);
  expect(page.current?.()).toBe(true);
  expect(await saving).toBe(true);
  expect(page.current?.()).toBe(false);
  release();
});
it("仅其他文档的实际变化和工作区失效通知视图，普通取消、当前输入及重复保存状态不通知", async () => {
  const { result, grant, request, documents, unmount } = setup();
  await waitFor(() => expect(result.current).toBeDefined());
  const provider = result.current!;
  const editor = documents.editor;
  const other = root + "/Other.java";
  const release = editor.retain(other, root);
  editor.receive(other, "interface Other {}");
  const notify = vi.fn();
  const stop = provider.subscribeInvalidation!(notify);
  editor.receive("C:/outside/file.java", "class Outside {}");
  editor.edit(path, "class App { int x; }");
  grant.cancel();
  expect(notify).not.toHaveBeenCalled();
  const first = await provider.query(request(), new AbortController().signal);
  editor.edit(other, "interface Other { void run(); }");
  expect(notify).toHaveBeenCalledOnce();
  expect(first.current?.()).toBe(false);
  const second = await provider.query(request(), new AbortController().signal);
  const saving = editor.save(other);
  expect(notify).toHaveBeenCalledOnce();
  expect(second.current?.()).toBe(true);
  expect(await saving).toBe(true);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(second.current?.()).toBe(false);
  grant.invalidate();
  expect(notify).toHaveBeenCalledTimes(3);
  stop();
  editor.edit(other, "interface Other {}");
  grant.invalidate();
  provider.subscribeInvalidation!(notify);
  unmount();
  grant.invalidate();
  expect(notify).toHaveBeenCalledTimes(3);
  release();
});
it("拒绝跨 epoch 分页、确认失败和已过期的结果", async () => {
  const { result, host, request, grant } = setup();
  await waitFor(() => expect(result.current).toBeDefined());
  const provider = result.current!;
  const { signal } = new AbortController();
  host.nextCursor = "next";
  const page = await provider.query(request(), signal);
  host.epoch++;
  await expect(
    provider.query({ ...request(), cursor: "next" }, signal),
  ).rejects.toThrow();
  grant.invalidate();
  expect(page.current?.()).toBe(false);
  host.confirmed = false;
  await expect(provider.query(request(), signal)).rejects.toThrow();
});
it.each(["abort", "unmount"])("%s 仅取消当前编辑操作", async (method) => {
  const { result, host, calls, request, unmount } = setup();
  await waitFor(() => expect(result.current).toBeDefined());
  host.stalled = true;
  const controller = new AbortController();
  const pending = result.current!.query(request(), controller.signal);
  await waitFor(() => expect(calls.some((c) => c.op === "editor")).toBe(true));
  if (method === "abort") controller.abort();
  else unmount();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(calls.map((c) => c.op)).toEqual([
    "editorCapabilities",
    "editor",
    "editorCancel",
  ]);
  expect(calls.at(-1)).toMatchObject({ id: "id" });
});

it("关闭尚有续页的弹层会释放请求，续页共享校验票据", async () => {
  const { result, host, request, calls } = setup();
  await waitFor(() => expect(result.current).toBeDefined());
  const provider = result.current!;
  const controller = new AbortController();
  host.nextCursor = "second";
  const first = await provider.query(request(), controller.signal);
  host.nextCursor = "third";
  const second = await provider.query(
    { ...request(), cursor: "second" },
    controller.signal,
  );
  expect(second.current).toBe(first.current);
  controller.abort();
  await waitFor(() =>
    expect(calls.filter((c) => c.op === "editorCancel")).toHaveLength(1),
  );
  expect(second.current?.()).toBe(false);
});

it("仅在宿主声明格式化后启用操作，必须通过同一版本 editorConfirm 检查", async () => {
  const { result, host, request, calls } = setup(["format"]);
  await waitFor(() => expect(result.current).toBeDefined());
  expect(shortcuts.enable).toHaveBeenCalledWith("editor.format");
  const format: EditorRequest = {
    ...request(),
    action: { op: "format", newline: "\n", style: "default" },
  };
  host.confirmed = false;
  await expect(
    result.current!.query(format, new AbortController().signal),
  ).rejects.toThrow();
  expect(calls.at(-1)).toMatchObject({
    op: "editorConfirm", path, epoch: host.epoch, id: format.requestId,
  });
});
