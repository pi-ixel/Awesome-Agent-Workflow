import { test, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CodeHub 跨站待办、分组排序、文件差异和批注往返", async ({ page }) => {
  test.setTimeout(120000);
  const deepFolder =
    "service/src/main/java/com/company/product/domain/inspection/review";
  const longPath = deepFolder + "/CodeInspectionProgressController.java";
  const dir = await mkdtemp(join(tmpdir(), "aaw-codehub-pw-"));
  try {
    await page.exposeFunction(
      "runMockCodehub",
      (args: string[]) =>
        new Promise((resolve) => {
          execFile(
            process.execPath,
            ["scripts/codehub-mock/cli.mjs", ...args, "--format", "json"],
            {
              env: {
                AAW_CODEHUB_MOCK_DIR: dir,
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
    await expect(
      group.getByRole("button", { name: /AI 检视全部|^选择$/ }),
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
    await expect(
      page.getByText("loadLatest();", { exact: false }),
    ).toBeVisible();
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
    await expect(
      page.getByRole("button", { name: "在会话中审查" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "就此请求提问" }),
    ).toHaveCount(0);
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
    await page.getByRole("button", { name: /批注修改后.*第 42 行/ }).click();
    const local = page.getByRole("region", { name: "本地建议" });
    const remote = page.getByRole("region", { name: "已发布" });
    await local.getByLabel("批注内容").fill("建议在加载前检查当前项目。");
    await local.getByRole("button", { name: "保存草稿" }).click();
    await expect(remote.getByText("建议在加载前检查当前项目。")).toHaveCount(0);
    await local.getByRole("button", { name: "跳过" }).click();
    await local.getByText("已跳过 1 条").click();
    await local.getByRole("button", { name: "恢复建议" }).click();
    await local.getByRole("button", { name: "采纳并发布" }).click();
    const card = remote
      .locator("article")
      .filter({ hasText: "建议在加载前检查当前项目。" });
    await expect(card).toHaveCount(1);
    await docs.click();
    await folder.click();
    await card.getByRole("button", { name: "review.ts:42" }).click();
    await expect(source).toHaveAttribute("aria-current", "true");
    await expect(
      page.locator("[data-diff-annotation-location=true]"),
    ).toHaveCount(1);
    await card.getByRole("button", { name: "回复" }).click();
    await card.getByLabel("回复内容").fill("已核对，保留原逻辑。");
    await card.getByRole("button", { name: "发布回复" }).click();
    const reply = remote
      .locator("article")
      .filter({ hasText: "已核对，保留原逻辑。" });
    await reply.getByRole("button", { name: "解决讨论" }).click();
    await reply.getByRole("button", { name: "重新打开" }).click();
    await expect(reply.getByRole("button", { name: "解决讨论" })).toBeVisible();
    await group.getByRole("button", { name: /#7400/ }).click();
    await expect(remote.getByText("需要，已补充重置逻辑。")).toBeVisible();
    await expect(card).toHaveCount(0);
    await group.getByRole("button", { name: /#1832/ }).click();
    await expect(card).toHaveCount(1);
    await expect(reply).toHaveCount(1);

    await page.goto("/tests/visual/codehubReviewFixture.html?ai-inspection");
    await group.getByRole("button", { name: /#1832/ }).click();
    const all = group.getByRole("button", { name: "AI 检视全部" });
    await expect(
      sidebar.getByRole("button", { name: "AI 检视全部" }),
    ).toHaveCount(1);
    await group.getByRole("button", { name: "选择", exact: true }).click();
    const run = group.getByRole("button", { name: /检视所选/ });
    await expect(run).toBeDisabled();
    const selectAll = group.getByRole("checkbox", { name: "全选" });
    await selectAll.press("Space");
    await expect(run).toHaveText("检视所选 (4)");
    await selectAll.press("Space");
    for (const id of [7400, 1832]) {
      await group
        .getByRole("checkbox", { name: new RegExp("#" + id) })
        .press("Space");
    }
    await expect(run).toHaveText("检视所选 (2)");
    await page.evaluate(() => sessionStorage.setItem("review-pause", "1"));
    await run.click();
    await expect(group.getByText("Agent 分析中")).toBeVisible({
      timeout: 15000,
    });
    await expect(group.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    await expect(group.getByText(/第 1\/1 批/)).toBeVisible();
    await expect(group.getByText(/已用 0:0[1-9]/)).toBeVisible();
    await page.evaluate(() => {
      sessionStorage.removeItem("review-pause");
      window.dispatchEvent(new Event("review-continue"));
    });
    await expect(group.getByText("检视完成 · 2 项成功")).toBeVisible({
      timeout: 30000,
    });
    await expect(group.getByText(/新增 1 条建议/)).toHaveCount(2);
    await expect(local.getByText("AI 建议")).toBeVisible();
    await expect(remote.getByText(/模拟建议/)).toHaveCount(0);
    await expect(
      sidebar.getByRole("region", { name: "已创建" }).getByText(/条本地建议/),
    ).toHaveCount(0);
    await group.getByRole("button", { name: /#723/ }).click();
    await expect(local.getByText("AI 建议")).toHaveCount(0);
    await all.click();
    await expect(group.getByText("检视完成 · 4 项成功")).toBeVisible({
      timeout: 45000,
    });
    await expect(group.getByText(/无新增建议/)).toHaveCount(2);
    await expect(local.getByText("AI 建议")).toHaveCount(1);
    await expect(remote.getByText(/模拟建议/)).toHaveCount(0);
    await group.getByRole("button", { name: "收起检视结果" }).click();
    await expect(group.getByText(/检视完成/)).toHaveCount(0);
    await page.evaluate(() => sessionStorage.setItem("review-fail", "1"));
    await all.click();
    const retry = group.getByRole("button", { name: "重试失败项" });
    await expect(retry).toBeVisible({ timeout: 45000 });
    await expect(group.getByText(/检视失败 · 模拟超时/)).toBeVisible();
    await retry.click();
    await expect(group.getByText("检视完成 · 1 项成功")).toBeVisible({
      timeout: 15000,
    });
    await expect(retry).toHaveCount(0);
    await expect(local.getByText("AI 建议")).toHaveCount(1);

    await page.goto("/tests/visual/codehubReviewFixture.html");
    await group.getByRole("button", { name: /#723/ }).click();
    await expect(local).toBeVisible();
    await expect(local.getByText("AI 建议")).toHaveCount(0);
    await expect(group.getByText(/条本地建议/)).toHaveCount(0);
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
    if (mode === "partial" && args[1] === "yellow")
      return { ...problem, stderr: "ENETUNREACH" };
    const data =
      args[0] === "user"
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
