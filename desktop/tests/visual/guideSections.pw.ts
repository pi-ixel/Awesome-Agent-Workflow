import { expect, test } from "@playwright/test";

test("renders the matching read-only guide when the desktop host is unavailable", async ({
  page,
}) => {
  await page.goto("/guide/index.html");
  for (const [section, file] of [
    ["main", "guide.md"],
    ["ui-craft", "ui-craft.md"],
    ["testing", "testing-gherkin-mc.md"],
    ["perf", "perf-hygiene.md"],
  ]) {
    const markdown = await page.request.get("/guide/" + file);
    expect(markdown.ok()).toBe(true);
    const heading = (await markdown.text()).match(/^# (.+)$/m)?.[1];
    expect(heading).toBeTruthy();
    await page.locator(`[data-section="${section}"]`).click();
    await expect(page.locator("#doc h1").first()).toHaveText(heading!);
    await expect(page.locator("#edit")).toBeHidden();
  }
});

test("ignores an older guide read that completes after a newer tab switch", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        invoke: async (_command: string, { section }: { section: string }) => {
          if (section === "ui-craft") {
            await new Promise((resolve) => window.setTimeout(resolve, 450));
            document.body.dataset.testSlowSectionComplete = "true";
          }
          return { text: "# " + section, edited: true };
        },
      },
    });
  });
  await page.goto("/guide/index.html");
  await expect(page.locator("#doc h1")).toHaveText("main");
  await page.locator('[data-section="ui-craft"]').click();
  await expect(page.locator("#edit")).toBeHidden();
  await page.locator('[data-section="testing"]').click();
  await expect(page.locator("#doc h1")).toHaveText("testing");
  await expect(page.locator("body")).toHaveAttribute(
    "data-test-slow-section-complete",
    "true",
  );
  await expect(page.locator("#doc h1")).toHaveText("testing");
  await expect(page.locator("#edit")).toBeVisible();
});

test("toggles optional module AGENTS.md injection while keeping main contract locked", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const modules: Record<string, boolean> = {
      "ui-craft": true,
      testing: true,
      perf: true,
    };
    (window as unknown as { __calls: unknown[] }).__calls = [];
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        invoke: (
          command: string,
          args: { section?: string; enabled?: boolean } = {},
        ) => {
          (window as unknown as { __calls: unknown[] }).__calls.push({
            command,
            args,
          });
          if (command === "tools_guide_load") {
            const sec = args.section ?? "main";
            return Promise.resolve({
              text: `# ${sec}\n\n正文内容`,
              edited: false,
              required: sec === "main",
              enabled: sec === "main" ? true : modules[sec] !== false,
              modules: { ...modules },
            });
          }
          if (command === "tools_guide_set_module" && args.section) {
            modules[args.section] = Boolean(args.enabled);
            return Promise.resolve({ ...modules });
          }
          return Promise.resolve(null);
        },
      },
    });
  });

  await page.goto("/guide/index.html");
  await expect(page.locator("#module-lock")).toBeVisible();
  await expect(page.locator("#module-toggle-wrap")).toBeHidden();

  await page.locator('[data-section="testing"]').click();
  await expect(page.locator("#module-lock")).toBeHidden();
  await expect(page.locator("#module-toggle-wrap")).toBeVisible();
  await expect(page.locator("#module-toggle")).toBeChecked();
  await expect(page.locator('[data-section="testing"]')).toHaveAttribute(
    "data-enabled",
    "true",
  );

  // 点击开关取消注入 AGENTS.md
  await page.locator("#module-toggle-wrap").click();
  await expect(page.locator("#module-toggle")).not.toBeChecked();
  await expect(page.locator('[data-section="testing"]')).toHaveAttribute(
    "data-enabled",
    "false",
  );
  await expect(page.locator("#status")).toContainText("已移出 AGENTS.md");

  // 切到其他标签再切回，开关状态持久保持
  await page.locator('[data-section="ui-craft"]').click();
  await expect(page.locator("#module-toggle")).toBeChecked();
  await page.locator('[data-section="testing"]').click();
  await expect(page.locator("#module-toggle")).not.toBeChecked();

  // 进入编辑态时隐藏模块开关，取消编辑后恢复显示
  await page.locator("#edit").click();
  await expect(page.locator("#module-toggle-wrap")).toBeHidden();
  await page.locator("#cancel").click();
  await expect(page.locator("#module-toggle-wrap")).toBeVisible();
});
