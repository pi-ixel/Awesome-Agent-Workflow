import uiCraftDoc from "./skillAssets/ui-craft.md?raw";
import testingGherkinMcDoc from "./skillAssets/testing-gherkin-mc.md?raw";
import perfHygieneDoc from "./skillAssets/perf-hygiene.md?raw";
import aawTestHarnessScript from "./skillAssets/aaw-test-harness.mjs?raw";

export const guideModuleIds = ["ui-craft", "testing", "perf"] as const;
export type GuideModuleId = (typeof guideModuleIds)[number];

export const defaultGuideModuleDocs: Readonly<Record<GuideModuleId, string>> = {
  "ui-craft": uiCraftDoc,
  testing: testingGherkinMcDoc,
  perf: perfHygieneDoc,
};

export interface ToolSkillAsset {
  readonly relativePath: string;
  readonly content: string;
  /** 对应「开发指导」窗口的可编辑分节标识；有值时同步优先读取用户编辑副本。 */
  readonly guideSection?: GuideModuleId;
}

/**
 * 随桌面端一起下发到用户 `chrys/skills/tool-dev/` 的配套文件。
 *
 * 直接通过 Vite `?raw` 引用唯一真源，并在同步时优先读取用户在开发指导窗口
 * 编辑过的副本，避免重启覆盖用户的自定义规范。
 */
export const toolDevSkillAssets: readonly ToolSkillAsset[] = [
  {
    relativePath: "references/ui-craft.md",
    content: uiCraftDoc,
    guideSection: "ui-craft",
  },
  {
    relativePath: "references/testing-gherkin-mc.md",
    content: testingGherkinMcDoc,
    guideSection: "testing",
  },
  {
    relativePath: "references/perf-hygiene.md",
    content: perfHygieneDoc,
    guideSection: "perf",
  },
  {
    relativePath: "scripts/aaw-test-harness.mjs",
    content: aawTestHarnessScript,
  },
];
