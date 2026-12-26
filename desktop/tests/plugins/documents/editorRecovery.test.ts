import { expect, it, vi } from "vitest";
import { createMarkdownEditor } from "../../../src/plugins/documents/editor/editor.ts";
import {
  restoreLineBreaks,
  mergeText,
} from "../../../src/plugins/documents/editor/textChanges.ts";
import type { RecoveryPort } from "../../../src/plugins/documents/editor/recovery.ts";

const root = "C:/project",
  path = root + "/Test.java";
function vault() {
  const records = new Map<string, { token: string; payload: string }>();
  const recovery: RecoveryPort = {
    read: (workspace, name) =>
      Promise.resolve(records.get(workspace + "|" + name) ?? null),
    write: (workspace, name, expected, payload) => {
      const key = workspace + "|" + name;
      if ((records.get(key)?.token ?? null) !== expected)
        return Promise.reject(new Error("令牌已变化"));
      if (payload === null) {
        records.delete(key);
        return Promise.resolve(null);
      }
      const token = crypto.randomUUID();
      records.set(key, { token, payload });
      return Promise.resolve(token);
    },
  };
  const read = vi.spyOn(recovery, "read");
  const write = vi.spyOn(recovery, "write");
  const saveText = vi.fn().mockResolvedValue(undefined);
  async function start(disk = "a", name = path, workspace = root) {
    const editor = createMarkdownEditor({
      saveText,
      saveMarkdown: vi.fn(),
      recovery,
    });
    editor.retain(name, workspace);
    await editor.openFile(name, disk, workspace, () => true);
    return editor;
  }
  return { read, write, recovery, saveText, records, start };
}
it("本地 Markdown 与源码统一校验项目授权，撤权后保留草稿且不换通道", async () => {
  const name = root + "/README.md";
  const saveText = vi.fn().mockRejectedValue(new Error("项目授权已撤销"));
  const saveMarkdown = vi.fn();
  const editor = createMarkdownEditor({ saveText, saveMarkdown });
  editor.retain(name, root);
  await editor.openFile(name, "# one\r\n", root, () => true);
  editor.edit(name, "# two\n");
  expect(await editor.save(name)).toBe(false);
  expect(saveText).toHaveBeenCalledWith(root, name, "# one\r\n", "# two\r\n");
  expect(saveMarkdown).not.toHaveBeenCalled();
  expect(editor.snapshot(name)?.text).toBe("# two\n");
  editor.dispose();
});
it("重启按工作区恢复，先保留草稿等待人工核对，保存后条件清理", async () => {
  const { start, saveText, records } = vault();
  const first = await start("\uFEFFa\r\n");
  first.edit(path, "中文😸\n");
  await first.flushRecovery(path);
  expect(records.size).toBe(1);
  first.dispose();
  const next = await start("\uFEFFa\r\n");
  const other = await start("a", path, "C:/different");
  expect(other.snapshot(path)?.text).toBe("a");
  expect(next.snapshot(path)).toMatchObject({
    recovered: true,
    conflict: false,
    text: "中文😸\n",
  });
  expect(saveText).not.toHaveBeenCalled();
  expect(await next.save(path)).toBe(true);
  expect(saveText).toHaveBeenCalledWith(
    root,
    path,
    "\uFEFFa\r\n",
    "\uFEFF中文😸\r\n",
  );
  expect(records.size).toBe(0);
  next.dispose();
  other.dispose();
});
it("磁盘变化先冻结自动覆盖，旧窗口不能抹掉另一个窗口的草稿", async () => {
  const { start, saveText, records } = vault();
  const first = await start();
  first.edit(path, "local");
  await first.flushRecovery(path);
  const next = await start("new disk");
  expect(next.snapshot(path)).toMatchObject({
    recovered: true,
    conflict: true,
    text: "local",
    externalBase: "new disk",
  });
  expect(await next.save(path)).toBe(false);
  expect(saveText).not.toHaveBeenCalled();
  first.edit(path, "new local");
  await first.flushRecovery(path);
  next.discard(path);
  await next.flushRecovery(path);
  expect(next.snapshot(path)?.recoveryError).toContain("恢复记录");
  expect([...records.values()][0]!.payload).toContain("new local");
  first.dispose();
  next.dispose();
});
it("未知格式不覆盖、无远端授权不落盘、读回失败不外泄宿主报错", async () => {
  const { records, start, write, read } = vault();
  records.set(root + "|" + path, {
    token: "v2",
    payload: JSON.stringify({ version: 2, text: "keep" }),
  });
  const old = await start();
  expect(old.snapshot(path)?.recoveryError).toContain("不兼容");
  old.edit(path, "new");
  await old.flushRecovery(path);
  expect(write).not.toHaveBeenCalled();
  const remote = "//aaw-remote/abc/path.java";
  const ssh = await start("a", remote, "//aaw-remote/abc/");
  ssh.edit(remote, "private");
  await ssh.flushRecovery(remote);
  expect(read).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
  read.mockRejectedValueOnce(new Error("private contents"));
  const failed = await start();
  expect(failed.snapshot(path)?.recoveryError).not.toContain(
    "private contents",
  );
  expect(failed.snapshot(path)?.recoveryError).toContain("无法读取");
  old.dispose();
  ssh.dispose();
  failed.dispose();
});
it("保存回执只推进本次版本，保存时输入的下一版本仍可在重启后恢复", async () => {
  const { start, saveText } = vault();
  const editor = await start();
  let finish!: () => void;
  saveText.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
  );
  editor.edit(path, "b");
  const saved = editor.snapshot(path)!;
  const writing = editor.save(path);
  const operationId = editor.snapshot(path)?.pendingSave?.operationId;
  editor.edit(path, "c");
  finish();
  await writing;
  expect(editor.snapshot(path)?.receipt).toEqual({
    docId: saved.docId,
    bufferVersion: saved.bufferVersion,
    status: "saved",
    operationId,
  });
  editor.dispose();
  const next = await start("b");
  expect(next.snapshot(path)).toMatchObject({
    text: "c",
    base: "b",
    conflict: false,
    recovered: true,
  });
  next.discard(path);
  await next.flushRecovery(path);
  next.dispose();
  const afterDiscard = await start("b");
  expect(afterDiscard.snapshot(path)?.recovered).not.toBe(true);
  afterDiscard.dispose();
});
it("保存中发生另一写入不清除冲突，覆盖仅按已确认版本比较", async () => {
  const { start, saveText } = vault();
  const editor = await start();
  let finish!: () => void;
  saveText.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
  );
  editor.edit(path, "b");
  const saving = editor.save(path);
  editor.edit(path, "d");
  editor.receive(path, "external");
  finish();
  expect(await saving).toBe(false);
  expect(editor.snapshot(path)).toMatchObject({
    text: "d",
    base: "b",
    externalBase: "external",
    conflict: true,
  });
  expect(await editor.save(path, true)).toBe(true);
  expect(saveText).toHaveBeenLastCalledWith(root, path, "external", "d");
  editor.dispose();
});
it("混合行尾、孤立 CR 和代理对保持原文，独立外部修改三方合并", async () => {
  const { start, saveText } = vault();
  const base = "\uFEFFa\r\nline\nmid\rfinal\r\n";
  const editor = await start(base);
  editor.edit(path, "changed\nline\nmid\nfinal\n");
  const external = base.replace("final", "😸");
  editor.receive(path, external);
  expect(editor.snapshot(path)).toMatchObject({
    base: external,
    conflict: false,
    text: "changed\nline\nmid\n😸\n",
  });
  await editor.save(path);
  expect(saveText).toHaveBeenLastCalledWith(
    root,
    path,
    external,
    external.replace("a", "changed"),
  );
  expect(restoreLineBreaks(base, "a\ninsert\nline\nmid\nfinal\n")).toBe(
    "\uFEFFa\r\ninsert\r\nline\nmid\rfinal\r\n",
  );
  expect(mergeText("a😸b", "a😀b", "a😸c")).toBe("a😀c");
  expect(mergeText("abc", "axc", "ayc")).toBeUndefined();
  editor.dispose();
});

it("未知回执阻止自动重试，须先核验真实磁盘", async () => {
  const { start, saveText } = vault();
  const editor = await start();
  saveText.mockRejectedValueOnce(new Error("保存回执超时"));
  editor.edit(path, "b");
  expect(await editor.save(path)).toBe(false);
  expect(editor.snapshot(path)?.receipt?.status).toBe("unknown");
  expect(await editor.save(path)).toBe(false);
  expect(saveText).toHaveBeenCalledTimes(1);
  editor.receive(path, "b");
  expect(editor.unsaved()).toHaveLength(0);
  editor.dispose();
});
it("连续键入时合并未开始的恢复写入，保存后只清理同一令牌", async () => {
  const { start, records, write } = vault();
  const editor = await start();
  editor.edit(path, "b");
  editor.edit(path, "c");
  editor.edit(path, "d");
  await editor.flushRecovery(path);
  expect(write).toHaveBeenCalledTimes(1);
  const record = [...records.values()][0]!;
  expect(record.payload).toContain('"text":"d"');
  await editor.save(path);
  expect(write).toHaveBeenLastCalledWith(root, path, record.token, null);
  editor.dispose();
});
