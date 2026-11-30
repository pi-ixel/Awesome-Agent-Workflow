import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("桌面依赖树和打包资源不再引入内置文档编辑器及转换服务", () => {
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
    packages: Record<string, unknown>;
  };
  const retired =
    /(?:^|\/)(?:@univerjs(?:-pro)?\/|@fortune-sheet\/|@docx-editor\.dev\/|(?:exceljs|pdfjs-dist|pdf-lib|pptist|aaw-office-runtime)$)/i;
  expect(
    Object.keys(lock.packages).filter((path) => retired.test(path)),
  ).toEqual([]);
  const config = JSON.parse(
    readFileSync("src-tauri/tauri.conf.json", "utf8"),
  ) as {
    bundle: { resources: Record<string, string> };
  };
  expect(JSON.stringify(config.bundle.resources)).not.toMatch(/office|pptist/i);
});
