/** 打开构建产物，把用例逐条演示一遍并截图。用法：node verify.mjs [截图目录] [用例号…] */
/* global document */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const [output = join(tmpdir(), "supervisor-shots"), ...only] =
  process.argv.slice(2);
mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const problems = [];
page.on("console", (entry) => {
  if (entry.type() === "error") problems.push(entry.text());
});
page.on("pageerror", (error) => problems.push(String(error.stack ?? error)));
await page.goto(pathToFileURL(join(here, "dist/index.html")).href);
await page.waitForSelector("[data-case]");
await page.waitForTimeout(800);
await page.screenshot({ path: join(output, "00-start.png") });

const ids = await page.$$eval("[data-case]", (rows) =>
  rows.map((row) => row.getAttribute("data-case")),
);
let failed = 0;
for (const id of ids) {
  if (only.length && !only.includes(id)) continue;
  const row = page.locator(`[data-case="${id}"]`);
  if ((await row.locator("[data-met]").count()) === 0)
    await row.locator("button").first().click();
  await row.getByRole("button", { name: "演示一遍" }).click();
  await page.waitForTimeout(600);
  await row
    .getByRole("button", { name: "演示一遍" })
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  await page
    .waitForFunction(
      (name) =>
        !document.querySelector(`[data-case="${name}"] [data-met="false"]`),
      id,
      { timeout: 12_000 },
    )
    .catch(() => {});
  await page.waitForTimeout(400);
  const missed = await row
    .locator('[data-met="false"]')
    .evaluateAll((lines) => lines.map((line) => line.textContent));
  const status = await page.locator('#cases [role="status"]').allTextContents();
  if (missed.length) failed += 1;
  console.log(
    missed.length ? "✗" : "✓",
    id,
    missed.join("；"),
    status.join(""),
  );
  await page.screenshot({ path: join(output, `${id}.png`) });
}
await browser.close();
console.log(
  `失败 ${failed}，控制台错误 ${problems.length}`,
  [...new Set(problems)].slice(0, 8).join("\n"),
);
process.exitCode = failed || problems.length ? 1 : 0;
