import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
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
    for (const script of [
      "build-workflow-service",
      "fetch-ops-sidecar",
      "fetch-agent-browser",
    ]) {
      writeFileSync(
        join(root, `scripts/${script}.mjs`),
        `console.log("${script}", process.argv.slice(2).join(" "), process.env.CARGO_PROFILE_RELEASE_OPT_LEVEL);`,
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
    expect(cold.stdout).toContain("build-workflow-service --locked z");
    expect(cold.stdout).not.toContain("--cached-release");
    expect(cold.stdout).toContain("fetch-ops-sidecar --force");
    expect(cold.stdout).toContain("compiled slides");
    expect(cold.stdout).not.toContain("built frontend");

    const warm = prepare("true");
    expect(warm.status, warm.stderr).toBe(0);
    expect(warm.stdout).toContain("--locked --cached-release z");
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

it("前端依赖缓存忽略应用版本，依赖摘要发生变化必须失效", () => {
  const root = mkdtempSync(join(tmpdir(), "aaw-ci-node-"));
  try {
    copyFileSync("scripts/ci-node/key.mjs", join(root, "key.mjs"));
    function key(version: string, integrity: string) {
      writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
      writeFileSync(
        join(root, "package-lock.json"),
        JSON.stringify({
          version,
          packages: {
            "": { version },
            "node_modules/dependency": { integrity },
          },
        }),
      );
      const result = spawnSync(process.execPath, ["key.mjs"], {
        cwd: root,
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toMatch(/^[a-f0-9]{64}$/);
      return result.stdout;
    }
    expect(key("0.1.99", "same")).toBe(key("0.1.100", "same"));
    expect(key("0.1.99", "same")).not.toBe(key("0.1.99", "changed"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("原生缓存覆盖所有嵌入文件，普通前端改动无需重编 Rust", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const build = workflow.slice(
    workflow.indexOf("  native_build:"),
    workflow.indexOf("  native:"),
  );
  expect(build).toContain("sparse-checkout-cone-mode: false");
  // Cargo 通过 libgit2 读取父目录的忽略规则，部分克隆必须提前拿到对应的 Git 对象。
  expect(build).toMatch(/^ +\/\.gitignore\r?$/m);
  expect(build).toMatch(/^ +\/desktop\/\.gitignore\r?$/m);
  const inputs = [...build.matchAll(/^ +\/desktop\/(.+?)\/?\r?$/gm)].map(
    (line) => line[1]!,
  );
  expect(inputs).toContain("src-tauri");
  for (const directory of ["src", "tests", "public"]) {
    expect(inputs).not.toContain(directory);
  }
  const files = readdirSync("src-tauri/src", {
    recursive: true,
    encoding: "utf8",
  })
    .filter((file) => file.endsWith(".rs"))
    .map((file) => join("src-tauri/src", file));
  files.push("src-tauri/build.rs");
  const external = new Set<string>();
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /\binclude(?:_str|_bytes)?!\s*\(\s*([^)]*)\)/g,
    )) {
      const literal = /^"([^"]+)"\s*,?\s*$/.exec(match[1]!);
      expect(literal, `请确认 ${file} 动态引入的编译依赖`).not.toBeNull();
      const path = relative(".", resolve(dirname(file), literal![1]!))
        .split(sep)
        .join("/");
      if (!path.startsWith("src-tauri/")) external.add(path);
    }
  }
  expect(external).toContain("tests/plugins/trace/native-contract.json");
  for (const path of external) {
    expect(
      inputs.some((input) => path === input || path.startsWith(input + "/")),
      path,
    ).toBe(true);
  }
});

it("原生缓存只代替编译，分片必须连续且完整，预构建不直接发布", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const build = workflow.slice(
    workflow.indexOf("  native_build:"),
    workflow.indexOf("  native:"),
  );
  const cache = readFileSync("scripts/native_test_cache.py", "utf8");
  for (const input of [
    "src-tauri",
    "tests/plugins/trace/native-contract.json",
    "public/guide/guide.md",
    "src/shared/styles/radii.css",
    "update-public-key.txt",
    ".gitattributes",
    "scripts/build-native-tests.mjs",
    "scripts/ci-wry.py",
    "scripts/native_test_cache.py",
  ]) {
    expect(build).toContain(`/desktop/${input}`);
  }
  for (const input of [
    '"rustc", "-vV"',
    '"cargo", "-vV"',
    '"git", "ls-files", "--stage"',
    "AAW_DESKTOP_UPDATE_PUBLIC_KEY",
    "AAW_DESKTOP_UPDATE_SERVER",
  ]) {
    expect(cache).toContain(input);
  }
  expect(build).toContain("run: python scripts/native_test_cache.py");
  expect(build).toContain('if ($env:EXPECTED.EndsWith("-$hash"))');
  expect(build).toMatch(
    /Compile native test executable\s+if: steps.native_test.outputs.cache-hit != 'true'/,
  );
  expect(workflow).toMatch(
    /name: Native Rust tests\s+if: matrix.group == 'unit'\s+env:/,
  );
  expect(workflow).toContain("if ($actual -cne $env:WORKBENCH_EXE_SHA)");
  expect(workflow).toContain("python3 desktop/scripts/verify_native_jobs.py");
  expect(workflow).toContain("needs.workbench_gate.result == 'success'");
  for (const [task, command] of [
    ["edge", "test:visual"],
    ["unit", "npm test"],
  ] as const) {
    const invocation = workflow
      .split("\n")
      .find((line) => line.includes(command) && line.includes("--shard="));
    const count = Number(invocation?.split("/").at(-1));
    expect(count).toBeGreaterThan(0);
    const shards = Array.from(
      workflow.matchAll(/- \{ task: (\w+), label: [^,]+, shard: (\d+) \}/g),
    )
      .filter((m) => m[1] === task)
      .map((m) => Number(m[2]));
    expect(shards).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  }
  expect(workflow).toContain('prefix="desktop-prepared-$PREPARED_KEY"');
  expect(workflow).toContain('prefix="desktop-windows-x64-$PREPARED_KEY"');
  expect(workflow.slice(workflow.indexOf("  publish:"))).toContain(
    "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/desktop-v')",
  );
});
