import { expect, it, onTestFinished, vi } from "vitest";
import type { HostService } from "../../src/plugins/host/service.ts";
import { createDesktopRuntime } from "../../src/bootstrap/bootstrap.ts";
import { standardAcpPeer } from "../helpers/standardAcpPeer.ts";
import { desktopSettingsKey } from "../../src/plugins/configuration/config.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { documentTab } from "../../src/plugins/documents/ui/documentTabs.tsx";

const path = "/layout";
async function start() {
  localStorage.setItem(
    desktopSettingsKey,
    JSON.stringify({ activeAgentId: "codeagent" }),
  );
  const peers: ReturnType<typeof standardAcpPeer>[] = [];
  let files!: HostService["files"];
  let browser!: HostService["browser"];
  const runtime = createDesktopRuntime(
    undefined,
    undefined,
    undefined,
    async (ctx) => {
      await installDesktopWorkbench(ctx);
      files = ctx.host.files;
      browser = ctx.host.browser;
      vi.spyOn(ctx.agents, "openTransport").mockImplementation(() => {
        const peer = standardAcpPeer();
        peer.handlers.set("session/load", () => ({}));
        peers.push(peer);
        return Promise.resolve(peer.client);
      });
    },
  );
  onTestFinished(async () => {
    peers.forEach((peer) => peer.peer.exit(0));
    await runtime.shutdown();
    localStorage.clear();
  });
  const { project, workbench, documents } = await runtime.ready;
  return {
    project,
    workbench,
    files,
    browser,
    editor: documents.editor,
    current: () => workbench.panels.getState().projects[path],
  };
}

it("同项目切换后，迟到的文件检查不能把旧文件开到新会话", async () => {
  const { project, workbench, current, files } = await start();
  await project.sessions.openSessionFromEntry(path, "a");
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const stat = vi.spyOn(files, "stat").mockImplementation(async (file) => {
    await gate;
    return { path: file, name: "old.txt", directory: false, symlink: false };
  });
  onTestFinished(() => {
    stat.mockRestore();
  });
  const pending = workbench.openPath(path, path + "/old.txt");
  await vi.waitFor(() => expect(stat).toHaveBeenCalled());
  await project.sessions.openSessionFromEntry(path, "b");
  workbench.panels.getState().tool(path, "files");
  resume();
  await pending;
  expect(current()?.active).toBe("files");
});

it("通过会话列表来回进入同一项目的两条会话，各自看到原工具", async () => {
  const { project, workbench, current } = await start();
  await project.sessions.openSessionFromEntry(path, "login");
  workbench.panels.getState().tool(path, "files");
  await project.sessions.openSessionFromEntry(path, "home");
  workbench.panels.getState().tool(path, "git");
  await project.sessions.openSessionFromEntry(path, "login");
  expect(current()?.tabs.map((tab) => tab.id)).toEqual(["files"]);
});

it("新会话立即使用空右栏，首发转正后保留草稿里打开的工具", async () => {
  const { project, workbench, current, browser } = await start();
  const adopt = vi.spyOn(browser, "adoptSession").mockResolvedValue(true);
  await project.sessions.openSessionFromEntry(path, "login");
  workbench.panels.getState().tool(path, "files");
  const opening = project.sessions.startNewSession(path);
  const fresh = current();
  workbench.panels.getState().tool(path, "browser");
  workbench.panels.getState().tool(path, "git");
  await opening;
  expect(fresh).toMatchObject({ open: false, tabs: [] });
  const session = project.conversation.foreground.session;
  const { agentKey, activeSessionId } = session.getState();
  if (!activeSessionId) {
    project.conversation.send(
      { workspacePath: path, agentKey: agentKey!, sessionId: null },
      "hello",
    );
    await vi.waitFor(() =>
      expect(session.getState().activeSessionId).toBeTruthy(),
    );
  }
  const id = session.getState().activeSessionId!;
  expect(adopt).toHaveBeenCalledWith(expect.stringContaining("draft:"), id);
  await project.sessions.openSessionFromEntry(path, "login");
  expect(current()?.active).toBe("files");
  await project.sessions.openSessionFromEntry(path, id);
  expect(current()?.active).toBe("git");
});

it("归档即忘记右栏，归档期间只临时查看，取消归档后从空白开始", async () => {
  const { project, workbench, current, browser } = await start();
  const available = vi.spyOn(browser, "isAvailable");
  const forget = vi
    .spyOn(browser, "forgetRestore")
    .mockResolvedValue(undefined);
  const clear = vi.spyOn(browser, "clearSessionData");
  const sessions = project.sessions;
  await sessions.openSessionFromEntry(path, "login");
  workbench.panels.getState().tool(path, "files");
  available.mockReturnValue(true);
  await sessions.archiveWithNotice(path, "login");
  available.mockRestore();
  expect(forget).toHaveBeenCalledWith({
    workspaceId: path,
    sessionId: "login",
  });
  expect(clear).not.toHaveBeenCalled();
  expect(current()).toMatchObject({ open: false, tabs: [] });
  workbench.panels.getState().tool(path, "git");
  await sessions.openSessionFromEntry(path, "other");
  await sessions.openSessionFromEntry(path, "login");
  expect(current()).toMatchObject({ open: false, tabs: [] });
  workbench.panels.getState().tool(path, "files");
  await sessions.unarchiveSession(path, "login");
  expect(current()).toMatchObject({ open: false, tabs: [] });
});

it("另一会话持有同一文件时关闭不询问，最后一处关闭才保护未保存修改", async () => {
  const { project, workbench, editor } = await start();
  const file = path + "/user.ts";
  const tab = documentTab(file, false);
  const panels = workbench.panels.getState();
  await project.sessions.openSessionFromEntry(path, "login");
  panels.openTab(path, tab);
  const release = editor.retain(file, path);
  editor.receive(file, "base");
  editor.edit(file, "updated");
  release();
  await project.sessions.openSessionFromEntry(path, "home");
  panels.openTab(path, tab);
  const dirty = workbench.navigationGuard.hasUnsaved?.(() =>
    panels.closingSession(path, { agent: "codeagent", session: "login" }),
  );
  expect(dirty).toBe(true);
  panels.closeTab(path, tab.id);
  const first = workbench.navigationGuard.pending();
  if (first) await editor.settle("cancel");
  await project.sessions.openSessionFromEntry(path, "login");
  panels.closeTab(path, tab.id);
  const last = workbench.navigationGuard.pending();
  if (last) await editor.settle("discard");
  expect([first, last]).toEqual([false, true]);
});

it("手动归档最后一个文件位置可以取消，明确放弃才清理", async () => {
  const { project, workbench, editor, current } = await start();
  const file = path + "/archive.ts";
  await project.sessions.openSessionFromEntry(path, "login");
  workbench.panels.getState().openTab(path, documentTab(file, false));
  const release = editor.retain(file, path);
  editor.receive(file, "base");
  editor.edit(file, "update");
  release();
  const archive = () => project.sessions.archiveWithNotice(path, "login");
  const attempt = archive();
  const pending = workbench.navigationGuard.pending();
  if (pending) await editor.settle("cancel");
  await attempt;
  const kept = current()?.tabs.length;
  const retry = archive();
  if (workbench.navigationGuard.pending()) await editor.settle("discard");
  await retry;
  expect([pending, kept, current()?.tabs.length]).toEqual([true, 1, 0]);
});

it("另一条会话只在树内预览时，关闭独立文件不算最后一处", async () => {
  const { project, workbench, editor } = await start();
  const file = path + "/tree.ts";
  const panels = workbench.panels.getState();
  await project.sessions.openSessionFromEntry(path, "a");
  panels.tool(path, "files");
  panels.setToolView(
    path,
    "tab/" + JSON.stringify(["files", "preview/" + path]),
    file,
  );
  const release = editor.retain(file, path);
  editor.receive(file, "base");
  editor.edit(file, "edited");
  release();
  await project.sessions.openSessionFromEntry(path, "b");
  panels.openTab(path, documentTab(file, false));
  panels.closeAll(path);
  const first = workbench.navigationGuard.pending();
  if (first) await editor.settle("cancel");
  await project.sessions.openSessionFromEntry(path, "a");
  panels.closeAll(path);
  const last = workbench.navigationGuard.pending();
  if (last) await editor.settle("discard");
  expect([first, last]).toEqual([false, true]);
});

it("目标连接尚未完成时在新右栏的操作留在目标会话", async () => {
  const { project, workbench, current } = await start();
  await project.sessions.openSessionFromEntry(path, "alpha");
  workbench.panels.getState().tool(path, "files");
  const opening = project.sessions.openSessionFromEntry(path, "beta");
  const next = current()?.open;
  workbench.panels.getState().tool(path, "git");
  await opening;
  const opened = current()?.active;
  await project.sessions.openSessionFromEntry(path, "alpha");
  expect([next, opened, current()?.active]).toEqual([false, "git", "files"]);
});

it("目标会话打开失败时回退到原右栏，不丢布局和标签", async () => {
  const { project, workbench, current } = await start();
  await project.sessions.openSessionFromEntry(path, "alpha");
  workbench.panels.getState().tool(path, "files");
  workbench.panels.getState().resize(path, 0.43);
  await expect(
    project.sessions.openSessionFromEntry(path, "other", "unavailable"),
  ).rejects.toThrow();
  expect(current()).toMatchObject({ active: "files", sizeRatio: 0.43 });
});
