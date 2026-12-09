import type { Context } from "cordis";
import { expect, it, vi } from "vitest";
import { apply } from "../../../src/plugins/office/ui/workbench.tsx";
import { registerDocumentPaths } from "../../../src/plugins/documents/ui/workbench.tsx";
import { DesktopWorkbench } from "../../../src/plugins/workbench/composition/workbench.ts";
import {
  formatRemoteProjectPath,
  resolveRelativeFileReference,
} from "../../../src/shared/panelPaths.ts";
import type { WorkbenchContributions } from "../../../src/plugins/workbench/types.ts";

it("本机及远程 PPTX 共用公共路径入口，远程标签标为只读", () => {
  const register = vi.fn();
  apply({
    office: { presentation: { open: vi.fn(), release: vi.fn() } },
    project: { drafts: { composer: { prefill: vi.fn() } } },
    workbench: { register },
    effect: (registerContribution: () => unknown) => registerContribution(),
  } as unknown as Context);
  const resolver = register.mock.calls.find(
    ([slot]) => slot === "pathResolvers",
  )?.[1] as WorkbenchContributions["pathResolvers"];
  const panel = register.mock.calls.find(
    ([slot]) => slot === "panels",
  )?.[1] as WorkbenchContributions["panels"];
  const target = { kind: "file", path: "C:/workspace/项目复盘.PPTX" } as const;
  expect(resolver.supports(target)).toBe(true);
  for (const path of [
    "C:/workspace/旧演示.ppt",
    "C:/workspace/笔记.docx",
    "deck.pptx",
  ]) {
    expect(resolver.supports({ kind: "file", path }), path).toBe(false);
  }
  expect(resolver.supports({ ...target, kind: "directory" })).toBe(false);
  const tab = resolver.resolve(target, "C:/workspace");
  if (tab instanceof Promise) throw Error("预期返回演示文稿标签");
  expect(tab).toEqual(resolver.resolve(target, "C:/workspace"));
  expect(panel.present?.(tab)).toMatchObject({
    title: "项目复盘.PPTX",
    typeLabel: "演示文稿",
  });
  const remote = {
    kind: "file",
    path: "//aaw-remote/rp_host/decks/季度汇报.PPTX",
  } as const;
  expect(resolver.supports(remote)).toBe(true);
  const remoteTab = resolver.resolve(remote, "//aaw-remote/rp_host/decks");
  if (remoteTab instanceof Promise) throw Error("预期返回只读演示文稿标签");
  expect(panel.present?.(remoteTab)).toMatchObject({
    title: "季度汇报.PPTX",
    typeLabel: "只读演示文稿",
  });
  expect(panel.keepMounted).toBe(true);
});

it("远程文件树与会话相对链接打开同一个只读 PPTX 标签", async () => {
  const workbench = new DesktopWorkbench(
    {} as never,
    {} as never,
    { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    { Window: () => null, exitGate: {} as never },
  );
  const root = formatRemoteProjectPath("ssh", "/srv/project");
  const file = `${root}/docs/季度汇报.pptx`;
  const openInFileManager = vi.fn();
  const stat = vi.fn((path: string) =>
    Promise.resolve({
      path,
      name: path.split("/").at(-1)!,
      directory: path === root,
      symlink: false,
    }),
  );
  const cleanup = [
    registerDocumentPaths(workbench, { stat, openInFileManager }),
  ];
  apply({
    office: { presentation: { open: vi.fn(), release: vi.fn() } },
    workbench: workbench.service,
    effect: (activate: () => () => void) => cleanup.push(activate()),
  } as unknown as Context);
  try {
    workbench.navigation.getState().openView("project-overview", root);
    await expect(workbench.openPath(root, file)).resolves.toBe(true);
    const link = resolveRelativeFileReference(root, "docs/季度汇报.pptx");
    expect(link?.path).toBe(file);
    await expect(
      workbench.openPath(root, link!.path, link!.line, undefined, { root }),
    ).resolves.toBe(true);
    const { tabs, active } = workbench.panels.getState().projects[root]!;
    const pptxId = `presentation:${file}`;
    expect(tabs.filter(({ kind }) => kind === "presentation")).toMatchObject([
      { id: pptxId, kind: "presentation", data: { path: file } },
    ]);
    expect(active).toBe(pptxId);
    expect(openInFileManager).not.toHaveBeenCalled();
    await expect(
      workbench.openPath(
        root,
        formatRemoteProjectPath("other", "/srv/project/docs/季度汇报.pptx"),
      ),
    ).rejects.toThrow("不属于当前远程主机");
  } finally {
    cleanup.reverse().forEach((dispose) => dispose());
    workbench.dispose();
  }
});
