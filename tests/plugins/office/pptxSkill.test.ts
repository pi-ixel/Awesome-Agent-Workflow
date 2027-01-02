import { expect, it, vi } from "vitest";
import type { Context } from "cordis";
import { apply } from "../../../src/plugins/office/ui/workbench.tsx";
import {
  annotationPrefix,
  selectPresentation,
} from "../../../src/plugins/office/skills/pptx/target.ts";
import { createPromptSkills } from "../../../src/plugins/project/composer/promptSkills.ts";
import { buildSlashItems } from "../../../src/plugins/project/conversation/ui/slash.ts";
import type { PanelTab } from "../../../src/plugins/workbench/types.ts";

const cwd = "C:/repo/worktree";
const one = `${cwd}/周报.pptx`;
const two = `${cwd}/发布计划.pptx`;
const panel = {
  active: "second",
  open: true,
  tabs: [
    { id: "first", kind: "presentation", data: { path: one } },
    { id: "second", kind: "presentation", data: { path: two } },
  ],
};

it("按批注、明确路径、选中标签和候选数量定位演示文稿", () => {
  expect(selectPresentation("改一下第二页", cwd, panel)).toMatchObject({
    path: two,
  });
  expect(
    selectPresentation("将 docs/季度报告.pptx 的标题换掉", cwd, panel),
  ).toMatchObject({
    path: `${cwd}/docs/季度报告.pptx`,
  });
  expect(
    selectPresentation("给 周报.pptx 增加一张图表", cwd, panel),
  ).toMatchObject({ path: one });
  expect(
    selectPresentation("在 PPTX 里创建一个图表", cwd, panel),
  ).toMatchObject({ path: two });
  expect(
    selectPresentation(
      `请按批注处理\n${annotationPrefix}${JSON.stringify(one)}\n修改指定的标题`,
      cwd,
      panel,
    ),
  ).toMatchObject({ path: one });
  expect(
    selectPresentation(
      `${annotationPrefix}${JSON.stringify(one)}\n${annotationPrefix}${JSON.stringify(two)}`,
      cwd,
      panel,
    ),
  ).toEqual({ choices: [one, two] });
  expect(
    selectPresentation("/pptx 改第二页", cwd, { ...panel, active: "files" }),
  ).toEqual({ choices: [one, two] });
  expect(selectPresentation("翻译 README", cwd, panel)).toBeUndefined();
});

it("新建任务选中本地草稿路径，远程地址不作为可编辑文件", () => {
  const result = selectPresentation("帮我做一份 PPT", cwd, panel);
  expect(result).toMatchObject({ createDraft: true });
  expect(result && "path" in result && result.path).toMatch(
    /^C:\/repo\/worktree\/演示文稿-[\da-f]{8}\.pptx$/,
  );
  expect(selectPresentation('/pptx 新建 "季度 回顾.pptx"', cwd, panel)).toEqual(
    {
      path: `${cwd}/季度 回顾.pptx`,
      createDraft: true,
    },
  );
  expect(
    selectPresentation("修改 //aaw-remote/rp_host/decks/demo.pptx", cwd, panel),
  ).toEqual({ choices: [] });
});

it("Office 注册内置 Skill 并把请求交给当前文档的同一草稿", async () => {
  const skills = createPromptSkills();
  const open = vi.fn().mockResolvedValue({
    executable: "C:/AAW/aaw-slides.exe",
    sessionFile: "C:/local/session.json",
    lease: "draft-lease",
    readOnly: false,
  });
  const release = vi.fn().mockResolvedValue(undefined);
  const openTab =
    vi.fn<(project: string, tab: PanelTab, isCurrent: () => boolean) => void>();
  const cleanups: (() => void)[] = [];
  apply({
    office: { presentation: { open, release } },
    project: { conversation: { promptSkills: skills } },
    workbench: {
      panels: {
        getState: () => ({ projects: { [cwd.toLowerCase()]: panel }, openTab }),
      },
      register: () => () => {},
    },
    effect: (activate: () => () => void) => cleanups.push(activate()),
  } as unknown as Context);
  const skill = skills.getState()[0]!;
  const [entry] = buildSlashItems([], [], undefined, [
    {
      id: skill.command,
      label: skill.command,
      description: skill.description,
      insertText: "/pptx",
    },
  ]).filter(({ label }) => label === "pptx");
  expect(entry).toMatchObject({ kind: "insert", insertText: "/pptx" });
  const context = { workspacePath: cwd, cwd, isCurrent: () => true };
  const prepared = await skill.prepare("改一下第二页", context);
  expect(open).toHaveBeenCalledWith(two);
  const opened = openTab.mock.lastCall;
  expect(opened?.[0]).toBe(cwd);
  expect(opened?.[1].data?.path).toBe(two);
  expect(opened?.[2]).toBe(context.isCurrent);
  expect(prepared?.text).toContain("C:/local/session.json");
  expect(prepared?.text).toContain("每条成功的写入都会保存到原件");
  await prepared?.release?.();
  expect(release).toHaveBeenCalledWith("draft-lease");
  cleanups.reverse().forEach((dispose) => dispose());
  expect(skills.getState()).toEqual([]);
});
