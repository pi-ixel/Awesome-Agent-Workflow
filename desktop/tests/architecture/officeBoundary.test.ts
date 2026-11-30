import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");
const text = (file: string) => readFileSync(join(root, file), "utf8");

it("仅在 Office 插件按需加载本地编辑器，并走统一文件跳转", () => {
  const plugin = "src/plugins/office/";
  for (const file of readdirSync(join(root, "src"), {
    recursive: true,
    encoding: "utf8",
  })) {
    const name = ("src/" + file).replaceAll("\\", "/");
    if (!/\.[cm]?[jt]sx?$/.test(name) || name.startsWith(plugin)) continue;
    expect(text(name), name).not.toMatch(/["']@univerjs(?:-pro)?\//);
  }
  const workbench = text(plugin + "ui/workbench.tsx");
  expect(workbench).toContain('register("pathResolvers"');
  expect(workbench).toContain('register("panels"');
  const panel = text(plugin + "ui/OfficePanel.tsx");
  for (const type of ["docs", "sheets", "slides", "pdf"]) {
    expect(panel).toContain(`() => import("../editors/${type}.ts")`);
  }
  expect(panel).not.toMatch(
    /@tauri-apps|office_import|office_export|reviewPath|aaw-office-review/,
  );
  expect(
    panel.slice(
      panel.indexOf("async function saveNote"),
      panel.indexOf("const isReadOnly"),
    ),
  ).not.toContain("document.save(");
  expect(text("src/plugins/host/index.ts")).toContain("office: host.office");
  expect(text("src/plugins/host/lifecycle/runtime.ts")).toContain(
    'this.invoke("office_import"',
  );
});

it("表格在工作表绘制图表，演示文稿使用隔离的本地 PPTist，只有 Office 宿主可以保存文件", () => {
  const plugin = "src/plugins/office/editors/";
  expect(text(plugin + "sheets.ts")).toContain("chartPainter(");
  expect(text(plugin + "sheets.ts")).not.toContain("preset-sheets-advanced");
  const slides = text(plugin + "slides.ts");
  expect(slides).toContain('setAttribute("sandbox", "allow-scripts")');
  expect(slides).toContain("MessageChannel");
  expect(slides).not.toMatch(
    /allow-same-origin|@univerjs-pro|localhost|127\.0\.0\.1/,
  );
  for (const file of ["office-pptist/App.vue", plugin + "slides.ts"])
    expect(text(file)).not.toMatch(/@tauri-apps|office_export|writeFile/);
  expect(text("office-pptist/App.vue")).toContain("activeElementIdList");
});
it("原生导出遇到缺失标注或不支持的编辑时只返回状态，写盘由宿主完成", () => {
  const exchange = text("office-runtime/exchange.mjs");
  expect(exchange).toContain("return localExport(request)");
  for (const file of readdirSync(join(root, "office-runtime")).filter((name) =>
    name.endsWith(".mjs"),
  )) {
    expect(text("office-runtime/" + file)).not.toMatch(
      /exportToBuffer|getExportQuota/,
    );
  }
  expect(exchange).not.toMatch(/writeFile|renameSync/);
  const rust = text("src-tauri/src/office.rs");
  expect(rust).toContain('result["kind"] != "exported"');
  expect(rust).toContain("persist_noclobber");
});

it("应用与转换进程的完整依赖树不再包含 Univer", () => {
  for (const path of ["package-lock.json", "office-runtime/package-lock.json"])
    expect(
      Object.keys(
        (JSON.parse(text(path)) as { packages: Record<string, unknown> })
          .packages,
      ).filter((name) => /node_modules\/@univerjs(?:-pro)?\//.test(name)),
    ).toEqual([]);
});
