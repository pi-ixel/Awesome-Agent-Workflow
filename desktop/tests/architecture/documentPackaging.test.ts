import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { expect, it } from "vitest";

it("桌面仅随包交付 Rust PPTX 编辑器并继续禁止旧转换运行时", () => {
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
    build: { beforeBuildCommand: string; beforeDevCommand: string };
    bundle: { resources: Record<string, string> };
  };
  expect(config.bundle.resources["../prototypes/presentation/dist/"]).toBe(
    "presentation/",
  );
  expect(config.build.beforeBuildCommand).toBe(
    "node scripts/prepare-release-assets.mjs",
  );
  expect(readFileSync("scripts/prepare-release-assets.mjs", "utf8")).toContain(
    'run(process.execPath, ["scripts/build-presentation.mjs"])',
  );
  expect(config.build.beforeDevCommand).toContain(
    "npm run presentation:build:debug &&",
  );
  expect(JSON.stringify(config.bundle.resources)).not.toMatch(/office|pptist/i);
});

it("随 Rust 编辑器打包的内联脚本可以解析", () => {
  const html = readFileSync("prototypes/presentation/src/editor.html", "utf8");
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) {
    new Script(script[1] ?? "", { filename: "presentation/editor.html" });
  }
});

it("发布前核对安装包与便携包都携带唯一的 PPTX 编辑器", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const verifier = readFileSync("scripts/test-package-contents.ps1", "utf8");
  expect(workflow).toContain('"$portable/presentation/aaw-slides.exe"');
  expect(workflow).toMatch(
    /Compress-Archive[^\r\n]+"\$portable\/presentation"/,
  );
  expect(workflow).toMatch(
    /Compress-Archive[^\r\n]+-DestinationPath "\$output\/\$stem-portable\.zip"\r?\n[ \t]+\.\/scripts\/test-package-contents\.ps1[^\r\n]+\r?\n[ \t]+\$checksums =/,
  );
  expect(workflow).toContain("./scripts/test-package-contents.ps1 -Installer");
  expect(workflow).toContain(
    "-SlidesBinary prototypes/presentation/dist/aaw-slides.exe",
  );
  expect(verifier).toContain("$setup.Length -gt 20MB");
  expect(verifier).toContain("$editors.Count -ne 1");
  expect(verifier).toContain(
    "(Get-ArchiveEntrySHA256 $archive.FullName $editors[0]) -cne $builtSlidesHash",
  );
});
