import { expect, test } from "@playwright/test";

const FIXTURE_URL = "/tests/visual/toolsProjectSessionFixture.html";

test.describe("工具开发会话归入普通「项目」列表 · 真实浏览器端到端实机验证", () => {
  test("新建开发工具直接进入普通「项目」列表（无「工具项目」分组），侧栏「从列表移除」持久生效且再次「继续开发」可恢复原会话", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(FIXTURE_URL);

    // 预置一个用户正在看的普通代码仓库
    await page.evaluate(() => {
      window.localStorage.clear();
      window.localStorage.setItem(
        "aaw-desktop/workspace/v1",
        JSON.stringify({
          version: 1,
          recent: [
            { path: "D:/work/my-app", lastOpenedAt: "2026-12-01T08:00:00Z" },
          ],
          favorites: [],
          toolPaths: {},
          projectFolders: {
            "d:/work/my-app": { name: "", relatedPaths: [] },
          },
        }),
      );
      window.localStorage.setItem(
        "aaw-e2e/catalog-sessions.v1",
        JSON.stringify({
          "D:/work/my-app": [
            {
              id: "sess-app-1",
              title: "主工程重构讨论",
              updatedAt: "2026-12-01T08:00:00Z",
            },
          ],
        }),
      );
    });
    await page.reload();

    const sidebar = page.getByLabel("左侧项目树");
    const projectSection = sidebar.locator('section[aria-label="项目"]');
    await expect(projectSection.getByText("my-app")).toBeVisible();
    await expect(
      sidebar.locator('section[aria-label="工具项目"]'),
    ).toHaveCount(0);

    // 在右侧工具中心输入需求并点击「开始做」
    const toolsPane = page.getByLabel("右侧工具中心");
    await toolsPane.getByRole("button", { name: /开发工具/ }).click();
    await toolsPane
      .getByRole("textbox", { name: "描述你要的工具" })
      .fill("做一个 json 格式化小工具");
    await toolsPane.getByRole("button", { name: "开始做" }).click();

    const expectedToolDir = "E:/aaw-data/tools/projects/u1/json";
    await expect(page.getByTestId("active-path")).toHaveText(expectedToolDir);
    const createdSessionId = await page
      .getByTestId("active-session-id")
      .textContent();
    expect(createdSessionId).toMatch(/^sess-new-/);

    // 核心断言 1：左侧绝不出现「工具项目」分区，新建工具直接挂在普通「项目」列表下且会话当前高亮
    await expect(
      sidebar.locator('section[aria-label="工具项目"]'),
    ).toHaveCount(0);
    const toolProjectRow = projectSection
      .locator(`[data-hint="${expectedToolDir}"]`)
      .locator("..");
    await expect(toolProjectRow).toBeVisible();
    const activeSessionRow = projectSection.getByRole("button", {
      name: `新工具开发会话 ${createdSessionId}`,
    });
    await expect(activeSessionRow).toBeVisible();
    await expect(activeSessionRow).toHaveAttribute("aria-current", "true");

    await page.screenshot({
      path: "node_modules/.cache/e2e-1-new-tool-in-project-list.png",
    });

    // 核心断言 2：在左侧项目树点击「更多操作 → 从列表移除 → 确认移除」，立即删除且刷新重启不复活
    await toolProjectRow.hover();
    await toolProjectRow.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "从列表移除" }).click();
    await page.getByRole("button", { name: "确认移除" }).click();

    await expect(
      projectSection.locator(`[data-hint="${expectedToolDir}"]`),
    ).toHaveCount(0);
    await expect(
      sidebar.locator('section[aria-label="工具项目"]'),
    ).toHaveCount(0);

    // 真实浏览器 reload 模拟重启：验证已移除的工具工作区不会因底层仍有历史会话而“诈尸”
    await page.reload();
    await expect(projectSection.getByText("my-app")).toBeVisible();
    await expect(
      projectSection.locator(`[data-hint="${expectedToolDir}"]`),
    ).toHaveCount(0);
    await expect(
      sidebar.locator('section[aria-label="工具项目"]'),
    ).toHaveCount(0);

    await page.screenshot({
      path: "node_modules/.cache/e2e-2-removed-stays-gone-after-reload.png",
    });

    // 核心断言 3：随后用户在工具中心点击「继续开发」，重新回到普通「项目」列表并恢复原会话（不新开空会话）
    await toolsPane.getByRole("button", { name: /开发工具/ }).click();
    await toolsPane.getByRole("button", { name: "继续开发" }).click();

    await expect(
      projectSection.locator(`[data-hint="${expectedToolDir}"]`),
    ).toBeVisible();
    await expect(page.getByTestId("active-session-id")).toHaveText(
      createdSessionId!,
    );
    // reload 之后计数器归零：点击「继续开发」没有新建空白会话（created-count === "0"），而是直接重连原历史会话（opened-count === "1"）
    await expect(page.getByTestId("created-count")).toHaveText("0");
    await expect(page.getByTestId("opened-count")).toHaveText("1");
  });

  test("旧版 AAW 升级兼容：原位旧工具与目录搬迁旧工具自动静默补挂到「项目」列表，点击「继续开发」重定向到新位置的历史 session，彻底卸载自动清理侧栏", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(FIXTURE_URL);

    const mainRepo = "D:/work/core-service";
    const inPlaceToolDir = "E:/aaw-data/tools/projects/u1/quick-notes";
    const legacyOldCsvDir =
      "D:/old-external/tool-library/550e8400/projects/u1/csv-viewer";
    const relocatedNewCsvDir = "E:/aaw-data/tools/projects/u1/csv-viewer";

    // 模拟旧版升级前的磁盘与配置现场：
    // - recentWorkspaces 只有用户的普通代码仓库（旧版排除表曾拦住所有工具目录）
    // - quick-notes 在原位置有旧会话 sess-legacy-notes
    // - csv-viewer 已从外置旧目录搬迁到 E:/aaw-data/tools/projects/u1/csv-viewer，但历史会话 sess-legacy-csv 仍登记在旧路径下
    await page.evaluate(
      ({ mainRepo, inPlaceToolDir, legacyOldCsvDir, relocatedNewCsvDir }) => {
        window.localStorage.clear();
        window.localStorage.setItem(
          "aaw-desktop/workspace/v1",
          JSON.stringify({
            version: 1,
            recent: [
              { path: mainRepo, lastOpenedAt: "2026-12-01T12:00:00Z" },
            ],
            favorites: [],
            toolPaths: {},
            projectFolders: {
              [mainRepo.toLowerCase()]: { name: "", relatedPaths: [] },
            },
          }),
        );
        window.localStorage.setItem(
          "aaw-e2e/virtual-fs.v1",
          JSON.stringify({
            [`${inPlaceToolDir}/manifest.json`]: JSON.stringify({
              schemaVersion: 1,
              id: "quick-notes",
              name: "闪电速记",
              version: "1.0.0",
            }),
            [`${inPlaceToolDir}/index.html`]: "<p>notes</p>",
            [`${relocatedNewCsvDir}/manifest.json`]: JSON.stringify({
              schemaVersion: 1,
              id: "csv-viewer",
              name: "CSV 表格查看器",
              version: "1.2.0",
            }),
            [`${relocatedNewCsvDir}/index.html`]: "<p>csv</p>",
          }),
        );
        window.localStorage.setItem(
          "aaw-e2e/installed-tools.v1",
          JSON.stringify([
            {
              package: {
                schemaVersion: 1,
                id: "quick-notes",
                name: "闪电速记",
                version: "1.0.0",
                html: "<p>notes</p>",
              },
              settings: {},
              dir: "E:/aaw-data/tools/installed/u1/quick-notes/versions/1.0.0",
              sourceDir: inPlaceToolDir,
            },
          ]),
        );
        window.localStorage.setItem(
          "aaw-desktop/session-project-owners.v1",
          JSON.stringify({
            [JSON.stringify([
              "claude",
              inPlaceToolDir.toLowerCase(),
              "sess-legacy-notes",
            ])]: inPlaceToolDir,
            [JSON.stringify([
              "claude",
              legacyOldCsvDir.toLowerCase(),
              "sess-legacy-csv",
            ])]: legacyOldCsvDir,
          }),
        );
        window.localStorage.setItem(
          "aaw-e2e/catalog-sessions.v1",
          JSON.stringify({
            [mainRepo]: [
              {
                id: "sess-core-1",
                title: "核心服务架构演进",
                updatedAt: "2026-12-01T12:00:00Z",
              },
            ],
            [inPlaceToolDir]: [
              {
                id: "sess-legacy-notes",
                title: "旧版速记工具历史对话",
                updatedAt: "2026-11-28T09:30:00Z",
              },
            ],
            [legacyOldCsvDir]: [
              {
                id: "sess-legacy-csv",
                title: "旧版搬迁前 CSV 历史对话",
                updatedAt: "2026-11-29T15:00:00Z",
              },
            ],
          }),
        );
        window.localStorage.setItem(
          "aaw-desktop.tools-workshop.v1",
          JSON.stringify({
            projectSessions: {
              [inPlaceToolDir.toLowerCase()]: "sess-legacy-notes",
              [legacyOldCsvDir.toLowerCase()]: "sess-legacy-csv",
            },
          }),
        );
      },
      { mainRepo, inPlaceToolDir, legacyOldCsvDir, relocatedNewCsvDir },
    );

    await page.reload();

    const sidebar = page.getByLabel("左侧项目树");
    const projectSection = sidebar.locator('section[aria-label="项目"]');

    // 1. 升级启动后无需点开工具中心，两个旧版工具均已自动出现在普通「项目」分组下，且未生成旧路径死节点、无「工具项目」分区
    await expect(
      sidebar.locator('section[aria-label="工具项目"]'),
    ).toHaveCount(0);
    await expect(
      projectSection.locator(`[data-hint="${mainRepo}"]`),
    ).toBeVisible();
    await expect(
      projectSection.locator(`[data-hint="${inPlaceToolDir}"]`),
    ).toBeVisible();
    await expect(
      projectSection.locator(`[data-hint="${relocatedNewCsvDir}"]`),
    ).toBeVisible();
    await expect(
      projectSection.locator(`[data-hint="${legacyOldCsvDir}"]`),
    ).toHaveCount(0);
    // 未保存展开偏好的旧项目默认收起，手动展开后可查看迁移的会话。
    for (const path of [inPlaceToolDir, relocatedNewCsvDir]) {
      const project = projectSection.locator(`[data-hint="${path}"][aria-expanded]`);
      await expect(project).toHaveAttribute("aria-expanded", "false");
      await project.click();
    }
    // 历史会话完整保留并挂载在新目录节点下
    await expect(
      projectSection.getByRole("button", { name: "旧版速记工具历史对话" }),
    ).toBeVisible();
    await expect(
      projectSection.getByRole("button", { name: "旧版搬迁前 CSV 历史对话" }),
    ).toBeVisible();

    // 2. 在工具中心对目录搬迁过的旧工具点击「继续开发」：精准重定向到新位置下的原历史 session（不新建空白 session）
    const toolsPane = page.getByLabel("右侧工具中心");
    await toolsPane.getByRole("button", { name: /开发工具/ }).click();
    const csvItem = toolsPane
      .getByRole("list", { name: "工具项目" })
      .getByRole("listitem")
      .filter({ hasText: "CSV 表格查看器" });
    await csvItem.getByRole("button", { name: "继续开发" }).click();

    await expect(page.getByTestId("active-path")).toHaveText(
      relocatedNewCsvDir,
    );
    await expect(page.getByTestId("active-session-id")).toHaveText(
      "sess-legacy-csv",
    );
    await expect(page.getByTestId("created-count")).toHaveText("0");
    await expect(page.getByTestId("opened-count")).toHaveText("1");
    await expect(
      projectSection.getByRole("button", { name: "旧版搬迁前 CSV 历史对话" }),
    ).toHaveAttribute("aria-current", "true");

    await page.screenshot({
      path: "node_modules/.cache/e2e-3-legacy-upgrade-relocated-resume.png",
    });

    // 3. 在工具中心彻底卸载并勾选「同时删除项目目录与工具数据」：左侧普通「项目」列表自动同步移除该工作区
    await toolsPane.getByRole("button", { name: /已安装/ }).click();
    const notesInstalledRow = toolsPane
      .getByRole("list", { name: "已安装工具" })
      .getByRole("listitem")
      .filter({ hasText: "闪电速记" });
    await notesInstalledRow
      .getByRole("button", { name: "更多操作：闪电速记" })
      .click();
    await page.getByRole("menuitem", { name: "卸载" }).click();
    await notesInstalledRow.getByText("同时删除项目目录与工具数据").click();
    await notesInstalledRow
      .getByRole("button", { name: "卸载", exact: true })
      .click();

    await expect(
      projectSection.locator(`[data-hint="${inPlaceToolDir}"]`),
    ).toHaveCount(0);
    await page.screenshot({
      path: "node_modules/.cache/e2e-4-purged-tool-removed-from-sidebar.png",
    });
  });
});
