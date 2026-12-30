import { test, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import type { CodehubHost } from "../../src/plugins/host/types.ts";

test("CodeHub 跨站待办、分组排序、文件差异和只读批注", async ({ page }) => {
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

  const notes = page.locator('aside[aria-label="批注"]');
  const question = notes.getByText("切换项目时也需要清理旧状态吗？");
  const answer = notes.getByText("需要，已补充重置逻辑。");
  const refresh = notes.getByRole("button", { name: "刷新批注" });
  const hide = page.getByRole("button", { name: "隐藏批注" });
  const show = page.getByRole("button", { name: "显示批注" });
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
  await page.getByRole("button", { name: "查看第 41 行批注" }).click();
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
  expect(unexpectedCommands).toEqual([]);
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
