const { chromium } = require("playwright"),
  cp = require("node:child_process"),
  assert = require("node:assert/strict");
const file = process.argv[2];
const app = cp.spawn(
  process.env.AAW_SLIDES_EXE || "target/debug/aaw-slides.exe",
  [
    "serve",
    file,
    "--session",
    file + ".json",
    "--desktop-origin",
    "http://localhost:1420",
  ],
  { stdio: ["pipe", "pipe", "inherit"] },
);
app.stdout.once("data", async (data) => {
  const browser = await chromium.launch({ headless: false, channel: "msedge" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1320, height: 900 },
    });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => console.error(e.stack));
    await page.goto(data.toString().trim());
    const cells = page.locator("#canvas .table-cell");
    await cells.first().waitFor();
    await page.bringToFront();
    await page.locator("#canvas").focus();
    await page.keyboard.press("Control+v");
    const count = async (n) =>
      page.waitForFunction(
        (n) => document.querySelectorAll("#canvas .table-cell").length === n,
        n,
      );
    await count(14);
    await page.locator("#undo").evaluate((b) => b.click());
    await count(9);
    await page.locator("#redo").evaluate((b) => b.click());
    await count(14);
    await cells.first().click();
    await page.locator("[data-inline-text]").first().waitFor();
    await page.keyboard.press("Control+v");
    await page.waitForFunction(() =>
      document
        .querySelector("#canvas .table-cell")
        .textContent.includes("华东"),
    );
    const a = await cells.first().boundingBox(),
      b = await cells.nth(6).boundingBox();
    await page.mouse.move(a.x + 18, a.y + 20);
    await page.mouse.down();
    await page.mouse.move(b.x + 18, b.y + 20, { steps: 6 });
    await page.mouse.up();
    assert.equal(await page.locator("#canvas .table-cell.selected").count(), 5);
    await page.keyboard.press("Control+c");
    await page.waitForTimeout(300);

    await page.locator("#save").click();
    await page.waitForFunction(() => document.querySelector("#save").disabled);
    await page.waitForTimeout(400);
  } finally {
    await browser.close();
    app.stdin.end();
  }
});
