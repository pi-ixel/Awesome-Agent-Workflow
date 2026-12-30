import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  exportToolProject,
  importToolArchive,
} from "../../../src/plugins/tools/runtime/projectArchive.ts";
import { missingEntryFiles } from "../../../src/plugins/tools/runtime/versions.ts";

function history(name: string) {
  return readFileSync(
    join(
      process.cwd(),
      "tests/plugins/tools/fixtures/compatibility",
      `${name}.zip`,
    ),
  );
}

describe("历史工具 ZIP", () => {
  it.each([
    "text-counter-1.0.0-source",
    "runtime-restart-standalone-1.0.0",
    "runtime-restart-bundled-1.0.0",
    "full-process-echo-1.0.0",
    "word-badge-1.0.0-source",
  ])("%s 保留原运行入口", (name) => {
    const archive = importToolArchive(history(name));
    expect(missingEntryFiles(archive.tool, Object.keys(archive.files))).toEqual(
      [],
    );
  });

  it("原始 preload 入口和包内依赖能够导出再导入", () => {
    const archive = importToolArchive(history("word-badge-1.0.0-source"));
    const restored = importToolArchive(
      exportToolProject(archive.tool, archive.files),
    );
    expect(restored.tool.preload).toBe("preload.js");
    expect(restored.files["node_modules/tiny-case/index.js"]).toEqual(
      archive.files["node_modules/tiny-case/index.js"],
    );
    expect(missingEntryFiles(restored.tool, ["index.html"])).toContain(
      "preload.js",
    );
  });
});
