import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
it("三方编辑器复用共享操作与状态色，文件读写只经宿主", () => {
  const code = readFileSync("src/plugins/git/ui/MergeEditor.tsx", "utf8");
  expect(code).toContain("shared/ui/controls.tsx");
  expect(code).not.toMatch(
    /@tauri-apps|node:fs|<button\b|(?:bg|text|border)-(?:green|amber|blue)-\d/,
  );
});
