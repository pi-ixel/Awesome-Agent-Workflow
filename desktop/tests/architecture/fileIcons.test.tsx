import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FileDisplayIcon } from "../../src/shared/ui/file-icons/fileDisplay.tsx";
import {
  ICON_VARIANTS,
  resolveIconName,
} from "../../src/shared/ui/file-icons/fileDisplayHelpers.ts";

it("文件树、文档标签及会话文件引用共用折角图标", () => {
  for (const file of [
    "shared/ui/file-icons/FileEntryLabel.tsx",
    "plugins/documents/ui/documentTabs.tsx",
    "plugins/project/conversation/ui/FileReferenceList.tsx",
    "shared/ui/MarkdownView.tsx",
  ]) {
    const source = readFileSync("src/" + file, "utf8");
    expect(source, file).toContain("<FileDisplayIcon");
    expect(source, file).toContain("resolveIconName(");
    expect(source, file).not.toContain("<FileIcon ");
  }
  for (const name of [...Object.keys(ICON_VARIANTS), "unknown"]) {
    const svg = renderToStaticMarkup(<FileDisplayIcon name={name} />);
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('fill="var(--color-file-');
    expect(svg).toContain('opacity="0.55"');
    expect(svg).not.toContain("<text");
  }
});

it("可执行文件、常见语言和普通文档使用不同标记", () => {
  const files = [
    "app.exe",
    "index.ts",
    "main.js",
    "app.py",
    "lib.rs",
    "README.md",
    "log.txt",
    "settings.json",
    "a.zip",
    "slides.pptx",
    "sheet.xlsx",
  ];
  const marks = files.map((file) => {
    const svg = renderToStaticMarkup(
      <FileDisplayIcon name={resolveIconName(file)} />,
    );
    return svg.split("<path").at(-1)?.split('"')[1];
  });
  expect(new Set(marks).size).toBe(files.length);
  expect(resolveIconName("D:/dist/README.EXE")).toBe("executable");
  expect(resolveIconName("app.exe.zip")).toBe("archive");
  expect(resolveIconName("app.exe.md")).toBe("markdown");
});
