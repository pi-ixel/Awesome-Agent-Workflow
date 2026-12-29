export type WrappedModelFamily = "claude" | "gemini" | "codex" | "other";

export interface WrappedDay {
  readonly day: string;
  readonly turns: number;
  readonly tokens: number;
}

export interface WrappedModelRank {
  readonly name: string;
  readonly family: string;
  readonly days: number;
  readonly turns: number;
}

export interface WrappedModelPeriod {
  readonly label: string;
  readonly claude: number;
  readonly gemini: number;
  readonly codex: number;
  readonly other: number;
}

export interface WrappedModels {
  readonly mainModel: WrappedModelRank | null;
  readonly ranking: readonly WrappedModelRank[];
  readonly monthly: readonly WrappedModelPeriod[];
  readonly familyCount: number;
  readonly mainFamilyShare: number;
}

export interface WrappedExtStat {
  readonly ext: string;
  readonly files: number;
}

export interface WrappedCodeChanges {
  readonly filesTouched: number;
  readonly linesAdded: number;
  readonly linesRemoved: number;
  readonly topExts: readonly WrappedExtStat[];
}

export interface WrappedHours {
  readonly counts: readonly number[];
  readonly busiest: number;
  readonly quietFrom: number;
  readonly quietLen: number;
}

export interface WrappedWorkdayThread {
  readonly id: string;
  readonly hours: number;
}

export interface WrappedWorkday {
  readonly day: string;
  readonly agentHours: number;
  readonly threads: readonly WrappedWorkdayThread[];
}

export interface WrappedThreadDay {
  readonly day: string;
  readonly prompts: number;
}

export interface WrappedLongestThread {
  readonly id: string;
  readonly prompts: number;
  readonly days: readonly WrappedThreadDay[];
}

export interface WrappedWorkflowStat {
  readonly name: string;
  readonly runs: number;
}

export interface WrappedWorkflows {
  readonly totalRuns: number;
  readonly completedRuns: number;
  readonly completedSteps: number;
  readonly topWorkflows: readonly WrappedWorkflowStat[];
}

export interface WrappedReport {
  readonly year: number;
  readonly zone: string;
  readonly since: string | null;
  readonly totalTurns: number;
  readonly totalTokens: number;
  readonly settledSessions: number;
  readonly weekendTurns: number;
  readonly daily: readonly WrappedDay[];
  readonly models: WrappedModels;
  readonly codeChanges: WrappedCodeChanges | null;
  readonly hours: WrappedHours;
  readonly workday: WrappedWorkday | null;
  readonly peakConcurrent: number;
  readonly longestThread: WrappedLongestThread | null;
  readonly workflows?: WrappedWorkflows | null;
  /** 仅用于本机前端悬停提示，严禁进入分享卡片。 */
  readonly threadTitles: Readonly<Record<string, string>>;
}

export type WrappedSlideId =
  | "start"
  | "overview"
  | "city"
  | "models"
  | "code"
  | "workflows"
  | "hours"
  | "workday"
  | "thread"
  | "title"
  | "finale";

export type WrappedPersonaId =
  | "multiThreadCommander"
  | "codeHarvester"
  | "nightArchitect"
  | "earlyBird"
  | "weekendWarrior"
  | "marathonRunner"
  | "modelExplorer"
  | "steadyBuilder";

export interface WrappedPersona {
  readonly id: WrappedPersonaId;
  readonly title: string;
  readonly tag: string;
  readonly desc: string;
  readonly reasons: readonly string[];
}

export type WrappedShareLayout = "land" | "port";
export type WrappedShareTheme = "dark" | "light";
