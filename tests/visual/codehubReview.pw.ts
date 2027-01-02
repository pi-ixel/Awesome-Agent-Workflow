import { test, expect, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CodehubHost } from "../../src/plugins/host/types.ts";

test("CodeHub 跨站待办、分组排序、文件差异和 Issue 栏", async ({ page }) => {
  test.setTimeout(120000);
  const deepFolder =
    "service/src/main/java/com/company/product/domain/inspection/review";
  const longPath = deepFolder + "/CodeInspectionProgressController.java";
  let commentReads = 0;
  let timeoutNextRefresh = false;
  const unexpectedCommands: string[] = [];
  await page.exposeFunction(
    "runMockCodehub",
    (args: string[]) =>
      new Promise((resolve) => {
        const offset = args[0] === "-H" ? 2 : 0;
        const [area, action] = args.slice(offset);
        if (area === "review" && action === "list") {
          commentReads++;
          if (timeoutNextRefresh) {
            timeoutNextRefresh = false;
            resolve({
              ok: false,
              code: 1,
              stderr: "",
              stdout: "",
              durationMs: 1,
              failure: "timeout",
            });
            return;
          }
        }
        if (!["list", "view", "changes"].includes(action ?? ""))
          unexpectedCommands.push([area, action].join(" "));
        execFile(
          process.execPath,
          ["scripts/codehub-mock/cli.mjs", ...args, "--format", "json"],
          {
            env: {
              SystemRoot: process.env.SystemRoot,
            },
            windowsHide: true,
          },
          (error, stdout, stderr) => {
            if (!error && args.includes("changes")) {
              const data = JSON.parse(stdout) as {
                changes: Record<string, unknown>[];
              };
              data.changes.push({
                ...data.changes[0],
                old_path: longPath,
                new_path: longPath,
              });
              stdout = JSON.stringify(data);
            }
            resolve({
              ok: !error,
              code: error ? 1 : 0,
              stdout,
              stderr,
              durationMs: 0,
            });
          },
        );
      }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tests/visual/codehubReviewFixture.html");
  const sidebar = page.getByRole("navigation", { name: "审查分组" });
  const group = sidebar.getByRole("region", { name: "待检视" });
  const toggle = group.getByRole("button", { name: "待检视" });
  await expect(group.getByRole("button", { name: /#\d+/ })).toHaveCount(4, {
    timeout: 30000,
  });
  for (const id of [7400, 1832, 723, 1663])
    await expect(group.getByText("#" + id, { exact: false })).toHaveCount(1);
  await expect(
    sidebar.getByText(/已关闭样本|已合并样本|仅待审核样本|草稿样本/),
  ).toHaveCount(0);
  await expect(sidebar.getByRole("combobox")).toHaveCount(0);
  await toggle.click();
  await expect(group.getByRole("button", { name: /#\d+/ })).toHaveCount(0);
  await toggle.click();
  await toggle.dragTo(sidebar.getByRole("button", { name: "待合并" }));
  await expect(sidebar.getByRole("region").first()).toHaveAccessibleName(
    "待检视",
  );
  await page.reload();
  await expect(sidebar.getByRole("region").first()).toHaveAccessibleName(
    "待检视",
  );
  await group.getByRole("button", { name: /#1832/ }).click();
  await expect(page.getByText("loadLatest();", { exact: false })).toBeVisible();
  await page.getByRole("tab", { name: "摘要" }).click();
  await expect(page.getByText("open CR", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "更改" }).click();
  const tree = page.getByRole("navigation", { name: "变更文件" });
  const source = tree.getByRole("button", { name: "src/review.ts" });
  const folder = tree.getByRole("button", { name: "src", exact: true });
  const docs = tree.getByRole("button", { name: "docs/review.md" });
  const search = tree.getByRole("searchbox", { name: "筛选变更文件" });
  await expect(source).toHaveAttribute("aria-current", "true");
  await expect(tree.getByRole("combobox")).toHaveCount(0);
  const divider = page.getByRole("separator", { name: "调整变更文件栏宽度" });
  const deepFile = tree.getByRole("button", { name: longPath });
  const folderLabel = tree.getByRole("button", {
    name: deepFolder,
    exact: true,
  });
  const readable = () =>
    Promise.all(
      [deepFile, folderLabel].map((row) =>
        row
          .locator("[data-file-entry-name]")
          .evaluate(
            (node) =>
              node.scrollWidth <= node.clientWidth + 1 &&
              node.scrollHeight <= node.clientHeight + 1,
          ),
      ),
    );
  await expect(folderLabel).toBeVisible();
  await expect.poll(readable).toEqual([true, true]);
  const initial = await tree.evaluate((node) => node.clientWidth);
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 60, { steps: 5 });
  await page.mouse.up();
  const wider = await tree.evaluate((node) => node.clientWidth);
  expect(wider).toBeGreaterThan(initial + 90);
  await expect.poll(readable).toEqual([true, true]);
  await divider.press("ArrowLeft");
  expect(await tree.evaluate((node) => node.clientWidth)).toBe(wider - 16);
  await tree.getByRole("button", { name: "收起全部目录" }).click();
  await expect(source).toHaveCount(0);
  await search.fill("review.ts");
  await expect(source).toBeVisible();
  await search.clear();
  await expect(source).toHaveCount(0);
  await tree.getByRole("button", { name: "定位当前文件" }).click();
  await expect(source).toBeVisible();
  await source.press("ArrowLeft");
  await expect(folder).toBeFocused();
  await folder.press("ArrowRight");
  await expect(source).toBeFocused();
  await tree.getByRole("button", { name: "展开全部目录" }).click();
  await folder.click();
  await expect(source).toHaveCount(0);
  await docs.click();
  await expect(docs).toHaveAttribute("aria-current", "true");
  await expect(page.getByText(/已阅/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "在会话中审查" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("textbox", { name: "就此请求提问" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "上一文件" }).click();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(source).toHaveAttribute("aria-current", "true");
  await search.fill("guide.md");
  await expect(docs).toHaveAttribute("aria-current", "true");
  await expect(source).toHaveCount(0);
  await search.fill("missing-file");
  await expect(page.getByText("没有匹配的文件")).toBeVisible();
  await search.clear();
  await page.getByRole("button", { name: "收起文件树" }).click();
  await expect(tree).toHaveCount(0);
  await page.getByRole("button", { name: "展开文件树" }).click();
  expect(await tree.evaluate((node) => node.clientWidth)).toBe(wider - 16);
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(divider).toBeHidden();
  await tree.getByRole("button", { name: "images/review.png" }).click();
  await expect(page.getByText("二进制文件不提供文本差异。")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await divider.dblclick();
  expect(await tree.evaluate((node) => node.clientWidth)).toBe(initial);
  await source.click();
  await page.getByRole("button", { name: "下一文件" }).click();
  await expect(
    page.getByText(/docs\/guide.md → docs\/review.md/),
  ).toBeVisible();
  await page.getByRole("button", { name: "下一文件" }).click();
  await expect(page.getByText("二进制文件不提供文本差异。")).toBeVisible();
  await page.getByRole("button", { name: "上一文件" }).click();
  await page.getByRole("button", { name: "上一文件" }).click();

  const notes = page.locator('aside[aria-label="Issue"]');
  const question = notes.getByText("切换项目时也需要清理旧状态吗？");
  const answer = notes.getByText("需要，已补充重置逻辑。");
  const refresh = notes.getByRole("button", { name: "刷新 Issue" });
  const hide = page.getByRole("button", { name: "隐藏 Issue" });
  const show = page.getByRole("button", { name: "显示 Issue" });
  await expect(question).toBeVisible();
  await expect(answer).toBeVisible();
  await expect(page.getByText("本地建议")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: /批注修改前|批注修改后|添加批注|保存草稿|回复|解决讨论|重新打开|发布/,
      includeHidden: true,
    }),
  ).toHaveCount(0);
  await expect(notes.getByRole("textbox")).toHaveCount(0);
  const resizer = page.getByRole("separator", { name: "调整 Issue 栏宽度" });
  const notesWidth = () => notes.evaluate((node) => node.clientWidth);
  const defaultWidth = await notesWidth();
  const handle = (await resizer.boundingBox())!;
  const x = handle.x + handle.width / 2;
  await page.mouse.move(x, handle.y + 60);
  await page.mouse.down();
  await page.mouse.move(x - 80, handle.y + 60, { steps: 5 });
  await page.mouse.up();
  const expanded = await notesWidth();
  expect(expanded).toBeGreaterThan(defaultWidth + 75);
  await resizer.press("ArrowRight");
  expect(await notesWidth()).toBe(expanded - 16);
  await docs.click();
  await folder.click();
  await notes.getByRole("button", { name: "review.ts:41" }).first().click();
  await expect(source).toHaveAttribute("aria-current", "true");
  await expect(
    page.locator("[data-diff-annotation-location=true]"),
  ).toContainText("reset();");
  timeoutNextRefresh = true;
  const previousReads = commentReads;
  await refresh.click();
  await expect(notes.getByRole("alert")).toContainText("超时");
  await expect(question).toBeVisible();
  await expect(answer).toBeVisible();
  await notes.getByRole("button", { name: "重试" }).click();
  await expect.poll(() => commentReads).toBe(previousReads + 2);
  await expect(notes.getByRole("alert")).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  await expect(question).toBeVisible();
  await expect(answer).toBeVisible();

  const diff = page.locator(
    '[aria-label="Git 左右差异"], [aria-label="Git 统一差异"]',
  );
  const diffWidth = () => diff.evaluate((element) => element.clientWidth);
  const withNotes = await diffWidth();
  await hide.click();
  await expect(notes).toBeHidden();
  await expect.poll(diffWidth).toBeGreaterThan(withNotes);
  await show.click();
  await expect(answer).toBeVisible();
  await expect.poll(diffWidth).toBe(withNotes);
  await hide.click();
  await page.getByRole("button", { name: "查看第 41 行 Issue" }).click();
  await expect(notes.getByRole("article").first()).toBeFocused();

  await hide.click();
  await group.getByRole("button", { name: /#7400/ }).click();
  await expect(
    page.getByText("platform/desktop #7400", { exact: true }),
  ).toBeVisible();
  await expect(show).toBeVisible();
  await expect(notes).toBeHidden();
  await show.click();
  await expect(question).toBeVisible();
  await expect(answer).toBeVisible();
  expect(await notesWidth()).toBe(expanded - 16);
  await resizer.dblclick();
  expect(await notesWidth()).toBe(defaultWidth);
  await page.setViewportSize({ width: 960, height: 800 });
  await expect(resizer).toBeHidden();
  await expect(question).toBeVisible();
  expect(unexpectedCommands).toEqual([]);
});

async function installIssueMock(
  page: Page,
  dir: string,
  onWrite: (args: string[]) => void | "timeout" | Promise<void>,
) {
  await page.exposeFunction("runMockCodehub", async (args: string[]) => {
    if (args.includes("create") && (await onWrite(args)) === "timeout") {
      return {
        ok: false,
        code: 1,
        stdout: "",
        stderr: "",
        failure: "timeout",
        durationMs: 1,
      };
    }
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      ["scripts/codehub-mock/cli.mjs", ...args, "--format", "json"],
      {
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          TEMP: tmpdir(),
          TMP: tmpdir(),
          TMPDIR: tmpdir(),
          AAW_CODEHUB_MOCK_DIR: dir,
        },
      },
    );
    return { ok: true, code: 0, stdout, stderr, durationMs: 0 };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tests/visual/codehubReviewFixture.html");
  await page
    .getByRole("region", { name: "待检视" })
    .getByRole("button", { name: /#723/ })
    .click();
}

test("空 Issue 列表支持从代码行提交并回到重命名文件的旧行", async ({
  page,
}) => {
  test.setTimeout(120000);
  const dir = await mkdtemp(join(tmpdir(), "aaw-codehub-issue-"));
  const writes: string[][] = [];
  let finishWrite!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  try {
    await installIssueMock(page, dir, async (args) => {
      writes.push(args);
      if (writes.length === 2) await delayed;
    });
    const group = page.getByRole("region", { name: "待检视" });
    const panel = page.locator('aside[aria-label="Issue"]');
    await expect(panel.getByText("当前请求暂无 Issue。")).toBeVisible();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "隐藏 Issue" }).click();
    const create = page.getByRole("button", {
      name: "提 Issue · 修改后 · 第 41 行",
    });
    await page.getByText("reset();", { exact: false }).first().hover();
    await expect(create).toHaveCSS("opacity", "1");
    await create.click();
    const body = panel.getByRole("textbox", { name: "Issue 内容" });
    const submit = panel.getByRole("button", { name: "提交 Issue" });
    await expect(body).toBeFocused();
    await expect(panel.getByText("reset();")).toBeVisible();
    await body.fill("  ");
    await expect(submit).toBeDisabled();
    await body.fill("长".repeat(4001));
    await expect(panel.getByRole("alert")).toContainText("已超出 1 个");
    await expect(submit).toBeDisabled();
    await panel.getByRole("button", { name: "取消" }).click();
    await expect(body).toHaveCount(0);
    expect(writes).toHaveLength(0);
    await create.click();
    await body.fill("请先清理状态。\n\n注意 95% 的情况！");
    await page
      .getByRole("button", { name: "提 Issue · 修改后 · 第 42 行" })
      .click();
    await expect(body).toHaveValue("请先清理状态。\n\n注意 95% 的情况！");
    await expect(panel.getByText("修改后 · 第 41 行")).toBeVisible();
    await submit.click();
    await expect(panel.getByText("请先清理状态。")).toBeVisible();
    await expect(panel.getByText("注意 95% 的情况！")).toBeVisible();
    await expect(panel.getByRole("article")).toBeFocused();
    await expect(panel).not.toContainText("aaw-review:");
    await expect(body).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.slice(-6)).toEqual([
      "--path",
      "src/review.ts",
      "--line",
      "41",
      "--side",
      "new",
    ]);
    const tree = page.getByRole("navigation", { name: "变更文件" });
    await tree.getByRole("button", { name: "docs/review.md" }).click();
    await page
      .getByRole("button", { name: "提 Issue · 修改前 · 第 1 行" })
      .click();
    await expect(panel.getByText("docs/guide.md")).toBeVisible();
    await body.fill("请保留旧说明。");
    await submit.click();
    await expect.poll(() => writes.length).toBe(2);
    await group.getByRole("button", { name: /#1832/ }).click();
    await expect(panel.getByText("需要，已补充重置逻辑。")).toBeVisible();
    await expect(body).toHaveCount(0);
    await group.getByRole("button", { name: /#723/ }).click();
    await expect(body).toBeDisabled();
    await expect(panel.getByRole("article")).toHaveCount(1);
    finishWrite();
    await expect(
      panel.getByRole("article").filter({ hasText: "请保留旧说明。" }),
    ).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.slice(-6)).toEqual([
      "--path",
      "docs/guide.md",
      "--line",
      "1",
      "--side",
      "old",
    ]);
    await tree.getByRole("button", { name: "images/review.png" }).click();
    await expect(page.getByRole("button", { name: /提 Issue ·/ })).toHaveCount(
      0,
    );
    await panel.getByRole("button", { name: "guide.md:1" }).click();
    await expect(
      page.locator("[data-diff-annotation-location=true]"),
    ).toContainText("# 审查");
    await group.getByRole("button", { name: /#1832/ }).click();
    await expect(panel.getByText("需要，已补充重置逻辑。")).toBeVisible();
    await expect(panel.getByText("请保留旧说明。")).toHaveCount(0);
  } finally {
    finishWrite();
    await rm(dir, { recursive: true, force: true });
  }
});

test("同侧拖选多行只提一条 Issue，支持反选、范围回跳并拒绝跨栏", async ({
  page,
}) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "aaw-codehub-range-"));
  const writes: string[][] = [];
  try {
    await installIssueMock(page, dir, (args) => {
      writes.push(args);
    });
    const panel = page.locator('aside[aria-label="Issue"]');
    const action = page.getByRole("button", { name: "提 Issue", exact: true });
    const body = panel.getByRole("textbox", { name: "Issue 内容" });
    const selected = page.locator("[data-diff-annotation-location=true]");
    await expect(panel.getByText("当前请求暂无 Issue。")).toBeVisible();
    const drag = async (
      start: string,
      end: string,
      reverse = false,
      fromEnd = false,
    ) => {
      // 清除上一次的选区，避免浏览器把下一次手势识别为拖放已选文字。
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      const cell = (at: string) => page.locator("[data-annotation-" + at + "]");
      await expect(cell(start)).toBeVisible();
      const first = (await cell(start).boundingBox())!;
      const last = (await cell(end).boundingBox())!;
      const a = {
        x: first.x + (fromEnd ? first.width - 1 : 1),
        y: first.y + first.height / 2,
      };
      const b = { x: last.x + last.width - 1, y: last.y + last.height / 2 };
      const [from, to] = reverse ? ([b, a] as const) : ([a, b] as const);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
    };
    await drag("old='41'", "new='42'");
    await expect(action).toHaveCount(0);
    await drag("new='41'", "new='42'", false, true);
    await action.click({ timeout: 5000 });
    await expect(panel.getByText("修改后 · 第 42 行")).toBeVisible();
    await expect(panel.locator("pre")).toHaveText("loadLatest();");
    await panel.getByRole("button", { name: "取消" }).click();
    await page.getByRole("button", { name: "隐藏 Issue" }).click();
    await drag("new='41'", "new='42'");
    await expect(action).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(action).toHaveCount(0);
    await drag("new='41'", "new='42'");
    await action.click({ timeout: 5000 });
    await expect(body).toBeFocused();
    await expect(panel.getByText("修改后 · 第 41–42 行")).toBeVisible();
    await expect(panel.locator("pre")).toHaveText("reset();\n  loadLatest();");
    await expect(selected).toHaveCount(2);
    await body.fill("重置和加载之间会有竞态吗？");
    await page
      .getByRole("button", { name: "提 Issue · 修改后 · 第 42 行" })
      .click();
    await expect(panel.getByText("修改后 · 第 41–42 行")).toBeVisible();
    await expect(body).toHaveValue("重置和加载之间会有竞态吗？");
    expect(writes).toHaveLength(0);
    await panel.getByRole("button", { name: "提交 Issue" }).click();
    const link = panel.getByRole("button", { name: "review.ts:41–42" });
    await expect(link).toBeVisible();
    await expect(panel.getByRole("article")).toHaveCount(1);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.slice(-6)).toEqual([
      "--path",
      "src/review.ts",
      "--line",
      "41-42",
      "--side",
      "new",
    ]);
    await page.getByRole("button", { name: "docs/review.md" }).click();
    await link.click();
    await expect(selected).toHaveText(["reset();", "loadLatest();"]);
    // 回跳后新建另一条 Issue，旧选区应立即让位给新草稿。
    await page
      .getByRole("button", { name: "提 Issue · 修改后 · 第 43 行" })
      .click();
    await expect(selected).toHaveText(["}"]);
    await panel.getByRole("button", { name: "取消" }).click();
    await expect(selected).toHaveCount(0);
    await drag("old='40'", "old='41'", true);
    await action.click({ timeout: 5000 });
    await expect(panel.getByText("修改前 · 第 40–41 行")).toBeVisible();
    await expect(panel.locator("pre")).toHaveText(
      "export function refresh() {\n  load();",
    );
    await body.fill("旧接口是否仍然需要？");
    await panel.getByRole("button", { name: "提交 Issue" }).click();
    const oldLink = panel.getByRole("button", { name: "review.ts:40–41" });
    await expect(oldLink).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.slice(-6)).toEqual([
      "--path",
      "src/review.ts",
      "--line",
      "40-41",
      "--side",
      "old",
    ]);
    await oldLink.click();
    await expect(selected).toHaveText([
      "export function refresh() {",
      "load();",
    ]);
    // 末行相同的单行与多行 Issue，代码行入口跟随当前选择。
    await page
      .getByRole("button", { name: "提 Issue · 修改后 · 第 42 行" })
      .click();
    await body.fill("单独核对加载逻辑");
    await panel.getByRole("button", { name: "提交 Issue" }).click();
    await expect(
      panel.getByRole("button", { name: "review.ts:42", exact: true }),
    ).toBeVisible();
    await expect(selected).toHaveText(["loadLatest();"]);
    await page
      .getByRole("button", { name: "查看第 42 行 Issue", exact: true })
      .click({ timeout: 5000 });
    await expect(
      panel.getByRole("article").filter({ hasText: "单独核对加载逻辑" }),
    ).toBeFocused();
    await link.click();
    await expect(
      page.getByRole("button", { name: "查看第 41–42 行 Issue" }),
    ).toBeVisible();
    await expect(selected).toHaveText(["reset();", "loadLatest();"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("提交超时且列表尚无记录时，先提示核对，明确确认才重新提交", async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), "aaw-codehub-retry-"));
  const writes: string[][] = [];
  try {
    await installIssueMock(page, dir, (args) => {
      writes.push(args);
      if (writes.length === 1) return "timeout";
    });
    const panel = page.locator('aside[aria-label="Issue"]');
    await page
      .getByRole("button", { name: "提 Issue · 修改后 · 第 41 行" })
      .click();
    const body = panel.getByRole("textbox", { name: "Issue 内容" });
    await body.fill("需要核对重置逻辑");
    const submit = panel.getByRole("button", {
      name: "提交 Issue",
      exact: true,
    });
    await submit.click();
    await expect(panel.getByRole("alert")).toContainText("超时");
    await panel.getByRole("button", { name: "核对上次提交" }).click();
    const confirm = panel.getByRole("button", { name: "确认重新提交" });
    await expect(confirm).toBeVisible();
    await expect(body).toHaveValue("需要核对重置逻辑");
    expect(writes).toHaveLength(1);
    await confirm.click();
    await expect(panel.getByRole("article")).toContainText("需要核对重置逻辑");
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("常驻侧栏不触发 CLI。缺失、登录失效、部分站点不可用均可恢复", async ({
  page,
}) => {
  let mode = "missing";
  let calls = 0;
  await page.exposeFunction("runMockCodehub", (args: string[]) => {
    calls++;
    const problem = {
      ok: false,
      code: 1,
      stderr: "",
      stdout: "",
      durationMs: 1,
    };
    if (mode === "missing") return { ...problem, failure: "missing" };
    if (mode === "auth")
      return { ...problem, stderr: "401 Unauthorized secret-example" };
    if (mode === "partial" && args[1] === "yellow" && args.includes("list"))
      return { ...problem, stderr: "ENETUNREACH" };
    const data =
      args[2] === "user"
        ? { username: "demo" }
        : args.includes("cr") && args.includes("need_my_review")
          ? [
              {
                iid: 123,
                state: "opened",
                title: "测试请求",
                path_with_namespace: "team/mock",
              },
            ]
          : [];
    return { ...problem, ok: true, code: 0, stdout: JSON.stringify(data) };
  });
  await page.goto("/tests/visual/codehubReviewFixture.html?sidebar-only");
  const enter = page.getByRole("button", { name: "进入代码审查" });
  await expect(enter).toBeVisible();
  expect(calls).toBe(0);
  await enter.click();
  await expect(page.getByText("未检测到 CodeHub CLI")).toBeVisible();
  await expect(page.getByText("选择一个审查请求")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("button")).toHaveCount(1);
  await expect(page.getByText(/指南|PATH/)).toHaveCount(0);
  expect(calls).toBe(1);
  mode = "auth";
  await page.getByRole("button", { name: "重新检测" }).click();
  await expect(
    page.getByText("请重新登录 CodeAgent", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/secret-example/)).toHaveCount(0);
  mode = "partial";
  await page.getByRole("button", { name: "重试" }).click();
  await expect(page.getByRole("alert")).toContainText("yellow");
  await expect(page.getByText("测试请求")).toHaveCount(1);
  mode = "ok";
  await page.getByRole("button", { name: "重试" }).click();
  await expect(page.getByText("测试请求")).toHaveCount(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

type InstallMock = typeof window & {
  installMockCodehub: NonNullable<CodehubHost["install"]>;
  installCalls: number;
};

test("缺少 CLI 时自动检测，补齐环境后自动安装，验证成功重新加载待办", async ({
  page,
}) => {
  let isInstalled = false;
  await page.exposeFunction("runMockCodehub", (args: string[]) => {
    if (!isInstalled)
      return {
        ok: false,
        failure: "missing",
        code: 1,
        stdout: "",
        stderr: "",
        durationMs: 1,
      };
    const data = args[2] === "user" ? { username: "demo" } : [];
    return {
      ok: true,
      code: 0,
      stdout: JSON.stringify(data),
      stderr: "",
      durationMs: 1,
    };
  });
  await page.addInitScript(() => {
    const mock = window as InstallMock;
    mock.installCalls = 0;
    mock.installMockCodehub = async (report) => {
      mock.installCalls++;
      if (mock.installCalls === 1)
        return { installed: false, missing: ["npm"] };
      if (mock.installCalls === 2) throw new Error("sensitive-npm-error");
      if (mock.installCalls === 3)
        return { installed: false, failure: "verify" };
      const proceed = () =>
        new Promise<void>((resolve) => {
          window.addEventListener("next-stage", () => resolve(), {
            once: true,
          });
        });
      report({ stage: "checking", message: "正在检测 CodeHub CLI…" });
      await proceed();
      report({
        stage: "installing",
        message: "正在安装 CodeHub CLI…",
        output: "已添加 1 个包",
      });
      await proceed();
      report({ stage: "verifying", message: "正在验证 CodeHub CLI…" });
      await proceed();
      return { installed: true, version: "1.0.0" };
    };
  });
  await page.goto("/tests/visual/codehubReviewFixture.html?sidebar-only");
  const calls = () => page.evaluate(() => (window as InstallMock).installCalls);
  expect(await calls()).toBe(0);
  await page.getByRole("button", { name: "进入代码审查" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("未检测到 Node.js/npm，请先安装后重新检测");
  await expect(page.getByRole("button")).toHaveCount(1);
  expect(await calls()).toBe(1);
  await alert.getByRole("button", { name: "重新检测" }).click();
  await expect(alert).toContainText("CodeHub CLI 安装失败");
  await expect(alert).not.toContainText("sensitive-npm-error");
  const retry = alert.getByRole("button", { name: "重试安装" });
  await retry.click();
  await expect(alert).toContainText("安装后未找到可用的 CodeHub CLI");
  await retry.click();
  const advance = () =>
    page.evaluate(() => window.dispatchEvent(new Event("next-stage")));
  await expect(page.getByText("正在检测 CodeHub CLI…")).toBeVisible();
  await advance();
  await expect(page.getByText("正在安装 CodeHub CLI…")).toBeVisible();
  await expect(page.getByText("已添加 1 个包")).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(0);
  await advance();
  await expect(page.getByText("正在验证 CodeHub CLI…")).toBeVisible();
  isInstalled = true;
  await advance();
  await expect(page.getByText("选择一个审查请求")).toBeVisible();
  expect(await calls()).toBe(4);
});

test("登录过期不触发安装，CLI 版本持续不兼容也只自动检查一次", async ({
  page,
}) => {
  let reads = 0;
  await page.exposeFunction("runMockCodehub", () => ({
    ok: false,
    code: 1,
    stdout: "",
    durationMs: 1,
    stderr:
      ++reads === 1
        ? "session expired, please run 'codehub-cli auth login'"
        : "unknown option --personal",
  }));
  await page.addInitScript(() => {
    const mock = window as InstallMock;
    mock.installCalls = 0;
    mock.installMockCodehub = () => {
      mock.installCalls++;
      return Promise.resolve({ installed: true });
    };
  });
  await page.goto("/tests/visual/codehubReviewFixture.html");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("请重新登录 CodeAgent");
  expect(await page.evaluate(() => (window as InstallMock).installCalls)).toBe(
    0,
  );
  await alert.getByRole("button", { name: "重试" }).click();
  await expect(alert).toContainText("需要更新 CodeHub CLI");
  await expect(alert.getByRole("button", { name: "重新检测" })).toBeVisible();
  expect(await page.evaluate(() => (window as InstallMock).installCalls)).toBe(
    1,
  );
  expect(reads).toBe(3);
  await alert.getByRole("button", { name: "重新检测" }).click();
  await expect.poll(() => reads).toBe(4);
  await expect(alert).toContainText("需要更新 CodeHub CLI");
  expect(await page.evaluate(() => (window as InstallMock).installCalls)).toBe(
    2,
  );
});
