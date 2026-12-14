import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("预热按命中情况构建 sidecar，校验缓存文件且不运行前端", () => {
  const root = mkdtempSync(join(tmpdir(), "aaw-release-sidecars-"));
  const slides = join(root, "prototypes/presentation/dist");
  const binary = process.platform === "win32" ? "aaw-slides.exe" : "aaw-slides";
  try {
    mkdirSync(join(root, "scripts"));
    mkdirSync(slides, { recursive: true });
    mkdirSync(join(root, "node_modules/vite/bin"), { recursive: true });
    copyFileSync(
      "scripts/prepare-release-assets.mjs",
      join(root, "scripts/prepare-release-assets.mjs"),
    );
    // 用独立脚本记录真实子进程的参数和环境，不下载依赖或调用编译器。
    for (const script of ["build-workflow-service", "fetch-ops-sidecar"]) {
      writeFileSync(
        join(root, `scripts/${script}.mjs`),
        `console.log("${script}", process.argv.slice(2).join(" "));`,
      );
    }
    writeFileSync(
      join(root, "scripts/build-presentation.mjs"),
      `import { writeFileSync } from "node:fs";
       if (process.env.CARGO_PROFILE_RELEASE_LTO) process.exit(1);
       writeFileSync("prototypes/presentation/dist/${binary}", "slides");
       console.log("compiled slides");`,
    );
    writeFileSync(
      join(root, "node_modules/vite/bin/vite.js"),
      'console.log("built frontend");',
    );
    function prepare(cacheHit: string, isWarmup = false, slidesHit = cacheHit) {
      const args = isWarmup ? ["--sidecars-only"] : [];
      return spawnSync(
        process.execPath,
        ["scripts/prepare-release-assets.mjs", ...args],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            AAW_DESKTOP_CI_RELEASE: "true",
            CARGO_PROFILE_RELEASE_LTO: "false",
            AAW_WORKFLOW_CACHE_HIT: cacheHit,
            AAW_SLIDES_CACHE_HIT: slidesHit,
            AAW_OPS_CACHE_HIT: cacheHit,
          },
        },
      );
    }
    const cold = prepare("", true);
    expect(cold.status, cold.stderr).toBe(0);
    expect(cold.stdout).toContain("build-workflow-service --locked");
    expect(cold.stdout).not.toContain("--cached-release");
    expect(cold.stdout).toContain("fetch-ops-sidecar --force");
    expect(cold.stdout).toContain("compiled slides");
    expect(cold.stdout).not.toContain("built frontend");

    const warm = prepare("true");
    expect(warm.status, warm.stderr).toBe(0);
    expect(warm.stdout).toContain("--locked --cached-release");
    expect(warm.stdout).not.toContain("--force");
    expect(warm.stdout).not.toContain("compiled slides");
    expect(warm.stdout).toContain("built frontend");

    writeFileSync(join(slides, binary), "changed");
    const invalid = prepare("true");
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("PPTX 编辑器缓存摘要不匹配");
    const partial = prepare("true", true, "false");
    expect(partial.status, partial.stderr).toBe(0);
    expect(partial.stdout).toContain("compiled slides");
    expect(partial.stdout).not.toContain("fetch-ops-sidecar");
    expect(partial.stdout).not.toContain("build-workflow-service");
    expect(partial.stdout).not.toContain("built frontend");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("仅在 main 推送和分支手动构建时保存二进制缓存，冷构建跳过读写", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const steps = workflow.split("      - name: ");
  for (const id of ["workflow_cache", "slides_cache", "ops_cache"]) {
    const restore = steps.find((step) => step.includes(`id: ${id}`));
    const save = steps.find((step) =>
      step.includes(`steps.${id}.outputs.cache-primary-key`),
    );
    expect(restore).toContain("inputs.release_cache != 'cold'");
    expect(restore).not.toContain("restore-keys:");
    expect(save).toContain("inputs.release_cache != 'cold'");
    expect(save).toContain(
      "github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    expect(save).toContain(
      "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
    );
    expect(save).toContain(`steps.${id}.outputs.cache-hit != 'true'`);
  }
});
