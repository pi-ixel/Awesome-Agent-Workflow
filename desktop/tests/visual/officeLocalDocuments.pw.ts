import type * as DocsEditor from "../../src/plugins/office/editors/docs.ts";
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { strToU8, strFromU8, zipSync, unzipSync } from "fflate";
import ExcelJS from "exceljs";
import type { OfficeEditor } from "../../src/plugins/office/editors/editor.ts";

function docx() {
  const parts = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml":
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>项目周报</w:t></w:r></w:p><w:p><w:r><w:t>交付计划</w:t></w:r></w:p></w:body></w:document>',
  };
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(parts).map(([k, v]) => [k, strToU8(v)]),
      ),
    ),
  ).toString("base64");
}
async function mount(
  page: Page,
  format: "docx" | "xlsx" | "pdf",
  bytes: string,
) {
  await page.goto("/tests/visual/officeLocalFixture.html");
  await page.evaluate(
    async ({ bytes, format }) => {
      document.querySelector<HTMLElement>(".office-editor")!.dataset.product =
        format;
      const path =
        "/src/plugins/office/editors/" +
        (format === "docx" ? "docs" : format === "xlsx" ? "sheets" : "pdf") +
        ".ts";
      const { openEditor } = (await import(
        /* @vite-ignore */ path
      )) as typeof DocsEditor;
      window.officeTestEditor = await openEditor({
        container: document.querySelector("#editor")!,
        snapshot: { [format + "Bytes"]: bytes },
        isDark: false,
        isReadOnly: false,
        onChange() {},
      });
    },
    { bytes, format },
  );
  const surface = page
    .locator(
      format === "docx"
        ? ".docx-editor"
        : format === "pdf"
          ? ".office-pdf-scroll"
          : ".fortune-container, #editor > section",
    )
    .first();
  for (const width of [640, 840, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(() =>
        surface.evaluate((el) =>
          Math.abs(
            el.getBoundingClientRect().right -
              document.documentElement.clientWidth,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);
  }
}
for (const format of ["docx", "xlsx"] as const) {
  test(format + " 本地选区修改、草稿与撤销", async ({ page }) => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("进度").getCell("A1").value = 10;
    const bytes =
      format === "docx"
        ? docx()
        : Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
    await mount(page, format, bytes);
    if (format === "docx") {
      await page.getByText("项目周报", { exact: true }).last().click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      await page.evaluate(() => window.officeTestEditor.annotate!("批注内容"));
      const saved = await page.evaluate(async () => {
        await window.officeTestEditor.flush();
        return String(window.officeTestEditor.snapshot().docxBytes);
      });
      const comments = unzipSync(Buffer.from(saved, "base64"))[
        "word/comments.xml"
      ];
      expect(strFromU8(comments!)).toContain("批注内容");
      await page.evaluate(() => window.officeTestEditor.undo());
      await page.getByText("项目周报", { exact: true }).last().click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
    } else {
      await page
        .locator(".fortune-cell-area")
        .click({ position: { x: 20, y: 10 } });
    }
    const before = await page.evaluate(
      () => window.officeTestEditor.target?.()?.description,
    );
    expect(before).toContain(format === "docx" ? "项目周报" : "10");
    await page.evaluate(async () => {
      const editor: OfficeEditor = window.officeTestEditor;
      await editor.target!()!.apply("27");
      await editor.flush();
    });
    if (format === "docx")
      await expect(page.getByText("27", { exact: true }).last()).toBeVisible();
    else
      expect(
        await page.evaluate(
          () => window.officeTestEditor.target?.()?.description,
        ),
      ).toContain("27");
    await page.evaluate(() => window.officeTestEditor.undo());
    if (format === "docx")
      await expect(
        page.getByText("项目周报", { exact: true }).last(),
      ).toBeVisible();
    else
      expect(
        await page.evaluate(
          () => window.officeTestEditor.target?.()?.description,
        ),
      ).toBe(before);
  });
}
for (const backwards of [false, true]) {
  test(
    "Word 跨段批注和 Agent 改写，反向选择：" + backwards,
    async ({ page }) => {
      await mount(page, "docx", docx());
      async function select() {
        await page
          .getByText(backwards ? "交付计划" : "项目周报", { exact: true })
          .last()
          .click();
        await page.keyboard.press(backwards ? "End" : "Home");
        await page.keyboard.press(
          backwards ? "Control+Shift+Home" : "Control+Shift+End",
        );
      }
      await select();
      const quote = await page.evaluate(() => window.officeTestEditor.quote());
      expect(quote).toContain("项目周报");
      expect(quote).toContain("交付计划");
      const bytes = await page.evaluate(async () => {
        const editor = window.officeTestEditor;
        await editor.annotate!("跨段");
        await editor.flush();
        return editor.snapshot().docxBytes as string;
      });
      const xml = strFromU8(
        unzipSync(Buffer.from(bytes, "base64"))["word/document.xml"]!,
      );
      expect(xml).toMatch(
        /commentRangeStart[\s\S]*项目周报[\s\S]*<\/w:p>[\s\S]*交付计划[\s\S]*commentRangeEnd/,
      );
      await select();
      await page.evaluate(async () => {
        await window.officeTestEditor.target!()!.apply("合并周报");
      });
      await expect(
        page.getByText("合并周报", { exact: true }).last(),
      ).toBeVisible();
      await page.evaluate(() => window.officeTestEditor.undo());
      await expect(
        page.getByText("交付计划", { exact: true }).last(),
      ).toBeVisible();
    },
  );
}

test("Excel 保留隐藏工作表并选择可见表；大跨度表分页显示远端内容", async ({
  page,
}) => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("内部计算", { state: "hidden" }).getCell("A1").value =
    "内部";
  book.addWorksheet("内部系数", { state: "veryHidden" });
  const ws = book.addWorksheet("公开进度");
  ws.getCell("A1").value = "第一项";
  const open = async () =>
    mount(
      page,
      "xlsx",
      Buffer.from(await book.xlsx.writeBuffer()).toString("base64"),
    );
  await open();
  await expect(page.getByText("内部计算", { exact: true })).not.toBeVisible();
  await expect(
    page.getByText("公开进度", { exact: true }).first(),
  ).toBeVisible();
  const grids = await page.evaluate(
    () =>
      window.officeTestEditor.snapshot().grids as {
        hide?: number;
        status?: number;
      }[],
  );
  expect(grids.map((s) => s.hide ?? 0)).toEqual([1, 1, 0]);
  for (let r = 2; r <= 101; r++) ws.getCell(r, 1).value = r;
  ws.getCell(50000, 200).value = "远端值";
  await open();
  await expect(
    page.getByText("工作表范围较大", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText("GR50000")).toBeVisible();
  await expect(page.getByText("远端值")).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(2);
});

test("PDF 离屏回收画布，返回页面恢复标注", async ({ page }) => {
  const bytes = await readFile(new URL("./office-pages.pdf", import.meta.url));
  await mount(page, "pdf", bytes.toString("base64"));
  const first = page.locator('[data-page="1"]'),
    last = page.locator('[data-page="30"]');
  await expect(first.locator("canvas")).toBeVisible();
  await page.evaluate(() =>
    window.officeTestEditor.target!()!.apply("[1,10,10,50,12]"),
  );
  await expect(first.locator("polygon")).toHaveCount(1);
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator("canvas")).toBeVisible();
  await expect(first.locator("canvas")).toHaveCount(0);
  await first.scrollIntoViewIfNeeded();
  await expect(first.locator("polygon")).toHaveCount(1);
  await expect(last.locator("canvas")).toHaveCount(0);
});
