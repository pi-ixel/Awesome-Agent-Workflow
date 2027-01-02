import { describe, expect, it } from "vitest";
import {
  defaultWrappedYear,
  hasEnoughWrappedData,
  isWrappedSeason,
  resolvePersona,
  slidesOf,
} from "../../../src/plugins/wrapped/model/report.ts";
import type { WrappedReport } from "../../../src/plugins/wrapped/types.ts";

function createBaseReport(
  overrides: Partial<WrappedReport> = {},
): WrappedReport {
  const counts = Array.from({ length: 24 }, (_, hr) =>
    hr >= 9 && hr <= 18 ? 10 : 0,
  );
  return {
    year: 2026,
    zone: "Asia/Shanghai",
    since: "2026-01-05",
    totalTurns: 100,
    totalTokens: 1_500_000,
    settledSessions: 12,
    weekendTurns: 10,
    daily: Array.from({ length: 10 }, (_, i) => ({
      day: `2026-01-${String(i + 5).padStart(2, "0")}`,
      turns: 10,
      tokens: 150_000,
    })),
    models: {
      mainModel: {
        name: "Claude Sonnet 4.6",
        family: "claude",
        days: 8,
        turns: 80,
      },
      ranking: [
        { name: "Claude Sonnet 4.6", family: "claude", days: 8, turns: 80 },
      ],
      monthly: [{ label: "1月", claude: 0.8, gemini: 0.2, codex: 0, other: 0 }],
      familyCount: 2,
      mainFamilyShare: 0.8,
    },
    codeChanges: null,
    hours: {
      counts,
      busiest: 10,
      quietFrom: 0,
      quietLen: 8,
    },
    workday: null,
    peakConcurrent: 1,
    longestThread: null,
    threadTitles: {},
    ...overrides,
  };
}

describe("wrapped slidesOf dynamic pruning", () => {
  it("includes all 10 slides when every data threshold is satisfied", () => {
    const report = createBaseReport({
      codeChanges: {
        filesTouched: 42,
        linesAdded: 3200,
        linesRemoved: 800,
        topExts: [{ ext: ".ts", files: 30 }],
      },
      workday: {
        day: "2026-08-19",
        agentHours: 28.5,
        threads: [{ id: "s1", hours: 28.5 }],
      },
      longestThread: {
        id: "s-long",
        prompts: 45,
        days: [{ day: "2026-06-10", prompts: 45 }],
      },
    });
    expect(slidesOf(report)).toEqual([
      "start",
      "overview",
      "city",
      "models",
      "code",
      "hours",
      "workday",
      "thread",
      "title",
      "finale",
    ]);
  });

  it("skips city, code, workday, and thread when optional thresholds are unmet", () => {
    const report = createBaseReport({
      daily: [
        { day: "2026-12-01", turns: 12, tokens: 120_000 },
        { day: "2026-12-02", turns: 12, tokens: 120_000 },
      ],
      codeChanges: {
        filesTouched: 0,
        linesAdded: 0,
        linesRemoved: 0,
        topExts: [],
      },
      workday: {
        day: "2026-12-01",
        agentHours: 24.0,
        threads: [{ id: "s1", hours: 24.0 }],
      },
      longestThread: {
        id: "s-short",
        prompts: 29,
        days: [{ day: "2026-12-01", prompts: 29 }],
      },
    });
    expect(slidesOf(report)).toEqual([
      "start",
      "overview",
      "models",
      "hours",
      "title",
      "finale",
    ]);
  });

  it("checks eligibility when any real turn or workflow record exists", () => {
    expect(
      hasEnoughWrappedData(
        createBaseReport({ totalTurns: 0, workflows: null, codeChanges: null }),
      ),
    ).toBe(false);
    expect(hasEnoughWrappedData(createBaseReport({ totalTurns: 1 }))).toBe(
      true,
    );
    expect(
      hasEnoughWrappedData(
        createBaseReport({
          totalTurns: 0,
          workflows: {
            totalRuns: 3,
            completedRuns: 2,
            completedSteps: 12,
            topWorkflows: [{ name: "AAW 轻量开发", runs: 3 }],
          },
        }),
      ),
    ).toBe(true);
  });

  it("includes workflows slide when workflow runs exist", () => {
    const report = createBaseReport({
      workflows: {
        totalRuns: 5,
        completedRuns: 4,
        completedSteps: 28,
        topWorkflows: [{ name: "AAW 轻量开发", runs: 5 }],
      },
    });
    expect(slidesOf(report)).toContain("workflows");
  });
});

describe("wrapped persona resolution", () => {
  it("matches multiThreadCommander when agentHours >= 36 or peakConcurrent >= 4", () => {
    const byHours = resolvePersona(
      createBaseReport({
        workday: {
          day: "2026-08-19",
          agentHours: 36.2,
          threads: [{ id: "s1", hours: 36.2 }],
        },
      }),
    );
    expect(byHours.id).toBe("multiThreadCommander");
    expect(byHours.title).toBe("多线指挥官");

    const byConcurrency = resolvePersona(
      createBaseReport({ peakConcurrent: 4 }),
    );
    expect(byConcurrency.id).toBe("multiThreadCommander");
  });

  it("matches codeHarvester when linesAdded >= 50,000", () => {
    const persona = resolvePersona(
      createBaseReport({
        codeChanges: {
          filesTouched: 300,
          linesAdded: 52_000,
          linesRemoved: 12_000,
          topExts: [{ ext: ".ts", files: 200 }],
        },
      }),
    );
    expect(persona.id).toBe("codeHarvester");
    expect(persona.title).toBe("代码收割机");
  });

  it("matches nightArchitect when 22:00~04:00 share >= 30%", () => {
    const counts = Array.from({ length: 24 }, (_, hr) =>
      hr === 23 ? 35 : hr === 14 ? 65 : 0,
    );
    const persona = resolvePersona(
      createBaseReport({
        hours: { counts, busiest: 14, quietFrom: 3, quietLen: 6 },
      }),
    );
    expect(persona.id).toBe("nightArchitect");
    expect(persona.title).toBe("深夜架构师");
  });

  it("matches earlyBird when 05:00~09:00 share >= 22%", () => {
    const counts = Array.from({ length: 24 }, (_, hr) =>
      hr === 6 ? 25 : hr === 14 ? 75 : 0,
    );
    const persona = resolvePersona(
      createBaseReport({
        hours: { counts, busiest: 14, quietFrom: 0, quietLen: 5 },
      }),
    );
    expect(persona.id).toBe("earlyBird");
    expect(persona.title).toBe("早鸟极客");
  });

  it("matches weekendWarrior when weekend turns share >= 32%", () => {
    const persona = resolvePersona(
      createBaseReport({ totalTurns: 100, weekendTurns: 35 }),
    );
    expect(persona.id).toBe("weekendWarrior");
    expect(persona.title).toBe("周末战神");
  });

  it("matches marathonRunner when longest thread prompts >= 120", () => {
    const persona = resolvePersona(
      createBaseReport({
        longestThread: {
          id: "s-long",
          prompts: 125,
          days: [
            { day: "2026-06-10", prompts: 60 },
            { day: "2026-06-11", prompts: 65 },
          ],
        },
      }),
    );
    expect(persona.id).toBe("marathonRunner");
    expect(persona.title).toBe("深度马拉松手");
  });

  it("matches modelExplorer when familyCount >= 4 and mainFamilyShare < 55%", () => {
    const persona = resolvePersona(
      createBaseReport({
        models: {
          mainModel: { name: "Claude Sonnet 4.6", family: "claude", days: 10, turns: 40 },
          ranking: [
            { name: "Claude Sonnet 4.6", family: "claude", days: 10, turns: 40 },
          ],
          monthly: [],
          familyCount: 4,
          mainFamilyShare: 0.42,
        },
      }),
    );
    expect(persona.id).toBe("modelExplorer");
    expect(persona.title).toBe("全栈探索者");
  });

  it("falls back to steadyBuilder when no specialized rule matches", () => {
    const persona = resolvePersona(createBaseReport());
    expect(persona.id).toBe("steadyBuilder");
    expect(persona.title).toBe("稳健长期主义者");
  });
});

describe("wrapped season window", () => {
  it("is active from Dec 25 through Jan 5 and picks previous year in January", () => {
    expect(isWrappedSeason(new Date(2026, 11, 24))).toBe(false);
    expect(isWrappedSeason(new Date(2026, 11, 25))).toBe(true);
    expect(isWrappedSeason(new Date(2026, 11, 31))).toBe(true);
    expect(isWrappedSeason(new Date(2027, 0, 1))).toBe(true);
    expect(isWrappedSeason(new Date(2027, 0, 5))).toBe(true);
    expect(isWrappedSeason(new Date(2027, 0, 6))).toBe(false);

    expect(defaultWrappedYear(new Date(2026, 11, 25))).toBe(2026);
    expect(defaultWrappedYear(new Date(2027, 0, 5))).toBe(2026);
  });
});
