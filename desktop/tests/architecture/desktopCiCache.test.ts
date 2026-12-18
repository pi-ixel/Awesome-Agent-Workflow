import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = readFileSync(
  "../.github/workflows/desktop.yml",
  "utf8",
).replaceAll("\r", "");

it("命中演示文稿缓存仍运行 Rust 测试，生成样本并执行全部性能场景", () => {
  // 在独立 Node 进程记录真实脚本的调用顺序，不加载 Windows 二进制文件。
  const probe = `
    const { basename, join } = require("node:path");
    const { mkdirSync, writeFileSync } = require("node:fs");
    const calls = [];
    require("node:child_process").execFileSync = (file, args, options) => {
      if (basename(file) === "slides-tests.exe") {
        calls.push([basename(file), ...args]);
        if (args.includes("--ignored")) {
          for (const count of ["83", "286"]) {
            const dir = join(options.env.AAW_SLIDES_PERF_DIR, count);
            mkdirSync(dir);
            writeFileSync(join(dir, "sample.pptx"), "");
          }
        }
      } else if (file === process.execPath) {
        calls.push([basename(options.env.AAW_SLIDES_EXE), args.at(-1), basename(args[1])]);
      } else {
        throw new Error(file);
      }
    };
    require("node:module").syncBuiltinESMExports();
    (async () => {
      await import("./scripts/test-slides-ci.mjs");
      require("node:module").runMain();
      console.log(JSON.stringify(calls));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const result = spawnSync(
    process.execPath,
    ["-e", probe, "./prototypes/presentation/verify-history-perf.cjs"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        AAW_SLIDES_TEST_CACHE_HIT: "true",
        AAW_SLIDES_CI_BIN: "true",
      },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    ["slides-tests.exe"],
    [
      "slides-tests.exe",
      "tests::build_history_perf_fixtures",
      "--ignored",
      "--exact",
    ],
    ["aaw-slides.exe", "--history-perf", "sample.pptx"],
    ["aaw-slides.exe", "--history-perf", "sample.pptx"],
    ["aaw-slides.exe", "--divider-stability", "divider-3.pptx"],
    ["aaw-slides.exe", "--divider-perf", "divider-3.pptx"],
    ["aaw-slides.exe", "--divider-perf", "divider-30.pptx"],
    ["aaw-slides.exe", "--thumbnails", "divider-30.pptx"],
    ["aaw-slides.exe", "--divider-perf", "divider-100.pptx"],
  ]);
});

it("演示文稿测试程序只能按完整编译输入复用，缓存命中仍须执行测试", () => {
  const inputs = workflow.slice(
    workflow.indexOf("Fingerprint presentation test binaries"),
    workflow.indexOf("Cache presentation editor test dependencies"),
  );
  for (const input of [
    "rustc -vV",
    "prototypes/presentation",
    "scripts/test-slides-ci.mjs",
    ".github/workflows/desktop.yml",
    "CARGO_PROFILE_DEV_DEBUG",
    "CARGO_INCREMENTAL",
    "runner.arch",
    "steps.slides_inputs.outputs.key",
  ]) {
    expect(inputs).toContain(input);
  }
  expect(inputs).not.toContain("restore-keys:");
  expect(inputs).toContain("inputs.release_cache != 'cold'");
});

it("候选包演练必须命中可信预构建，演练产物不参与正式签名发布", () => {
  expect(workflow).toContain(
    "inputs.verify_prepared && steps.candidate.outputs.artifact_id == ''",
  );
  expect(workflow).toContain("then prefix=desktop-rehearsal");
  const signing = workflow.slice(
    workflow.indexOf("- name: Sign Desktop update manifest"),
  );
  expect(signing).toMatch(
    /Sign Desktop update manifest\s+if: github.event_name == 'push' && startsWith\(github.ref, 'refs\/tags\/desktop-v'\)/,
  );
  expect(signing.slice(signing.indexOf("  publish:"))).toContain(
    "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/desktop-v')",
  );
});
