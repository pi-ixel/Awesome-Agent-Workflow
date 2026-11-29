import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");
const text = (file: string) => readFileSync(join(root, file), "utf8");

it("仅在 Office 插件按需加载 Univer 编辑器，并走统一文件跳转", () => {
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
  expect(panel).not.toMatch(/@tauri-apps|office_import|office_export/);
  expect(text("src/plugins/host/index.ts")).toContain("office: host.office");
  expect(text("src/plugins/host/lifecycle/runtime.ts")).toContain(
    'this.invoke("office_import"',
  );
});

it("原生导出遇到缺失标注或授权限制时只返回状态，写盘由宿主完成", () => {
  const exchange = text("office-runtime/exchange.mjs");
  expect(exchange).toContain("unsupported_patch_kind");
  expect(exchange).toContain('kind: "unsupported"');
  expect(exchange).not.toMatch(/writeFile|renameSync/);
  const rust = text("src-tauri/src/office.rs");
  expect(rust).toContain('result["kind"] != "exported"');
  expect(rust).toContain("persist_noclobber");
});
