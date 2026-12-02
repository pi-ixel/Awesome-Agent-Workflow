/**
 * 重新生成仓库里的 `skills/tool-dev/SKILL.md`。
 *
 * 手册唯一真源在 `src/plugins/tools/runtime/guide.ts`（工具项目里的
 * `AGENTS.md`、指导窗口、技能目录三处共用）。运行时 `workshop.ts` 会把
 * `toolGuideSkill()` 写进用户的技能目录，但仓库里给人看 / 给技能安装器
 * 用的那份副本不会自动更新——改了 guide.ts 之后跑一次本脚本同步它。
 *
 * 用法：npm run tools:guide-skill
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { format, resolveConfig } from "prettier";

const rawTextPlugin = {
  name: "vite-raw-text",
  setup(buildContext) {
    buildContext.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: join(args.resolveDir, args.path.slice(0, -4)),
      namespace: "raw-text",
    }));
    buildContext.onLoad({ filter: /.*/, namespace: "raw-text" }, (args) => ({
      contents: readFileSync(args.path, "utf8"),
      loader: "text",
    }));
  },
};

const desktop = fileURLToPath(new URL("../", import.meta.url));
// 中间产物放缓存目录。以前借 `tools-runtime/dist` 用，P3 删掉那个目录后
// 这里就没有理由再依赖它——esbuild 的产物用完即弃，留在仓库里只会误导人。
const staged = join(desktop, "node_modules", ".cache", "aaw-guide");
mkdirSync(staged, { recursive: true });
const entry = join(staged, "skill-entry.mjs");
await build({
  entryPoints: [
    join(desktop, "src", "plugins", "tools", "runtime", "guideEntry.ts"),
  ],
  outfile: entry,
  bundle: true,
  format: "esm",
  plugins: [rawTextPlugin],
});
const { markdown } = await import(pathToFileURL(entry).href);
// toolGuideSkill 不进 guideEntry（构建期只需要 markdown），这里单独 bundle。
const skillEntry = join(staged, "skill-only.mjs");
await build({
  entryPoints: [
    join(desktop, "src", "plugins", "tools", "runtime", "guide.ts"),
  ],
  outfile: skillEntry,
  bundle: true,
  format: "esm",
  plugins: [rawTextPlugin],
});
const guide = await import(pathToFileURL(skillEntry).href);
const skillMd = guide.toolGuideSkill();
const target = join(dirname(desktop), "skills", "tool-dev", "SKILL.md");
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, skillMd);
// 同步配套参考卡与零依赖测试基座到仓库 skills/tool-dev/，保持与前端运行时打包同一真源。
const assetRoot = join(
  desktop,
  "src",
  "plugins",
  "tools",
  "runtime",
  "skillAssets",
);
const skillAssets = [
  ["ui-craft.md", join("references", "ui-craft.md")],
  ["testing-gherkin-mc.md", join("references", "testing-gherkin-mc.md")],
  ["perf-hygiene.md", join("references", "perf-hygiene.md")],
  ["aaw-test-harness.mjs", join("scripts", "aaw-test-harness.mjs")],
];
for (const [sourceName, destRel] of skillAssets) {
  const dest = join(dirname(target), destRel);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(assetRoot, sourceName), dest);
}
// 开发指导窗口直接读这份：`public/` 会被 Vite 原样复制到产物根目录，
// 所以窗口不需要任何后端就能拿到正文。与上面那份同源，不会出现"窗口里说的"
// 与"AI 读到的"不一致。
const publicGuide = join(desktop, "public", "guide");
mkdirSync(publicGuide, { recursive: true });
for (const [sourceName, destRel] of skillAssets) {
  if (destRel.endsWith(".md"))
    copyFileSync(join(assetRoot, sourceName), join(publicGuide, sourceName));
}
const guidePath = join(publicGuide, "guide.md");
const formatterOptions = await resolveConfig(guidePath);
writeFileSync(
  guidePath,
  await format(markdown, { ...formatterOptions, filepath: guidePath }),
);
console.log(`skill manual written: ${target} (${skillMd.length} chars)`);
