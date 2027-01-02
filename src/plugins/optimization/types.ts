import type { AgentLaunch } from "../agents/types.ts";
import type {
  OptimizationRole,
  OptimizationSnapshot,
  TreeVersion,
} from "../../contracts/optimization/types.ts";

export interface VerificationTask {
  id: string;
  title: string;
  group: "training" | "acceptance";
  prompt: string;
  rubric: string;
  checks: { command: string[]; timeoutMs: number }[];
}
export interface VerificationPlan {
  regression: string;
  tasks: VerificationTask[];
}
export interface RoleSetting {
  agentId: string;
  modelId: string;
  launch: AgentLaunch;
}
export interface OptimizationSettings {
  goal: string;
  maxRounds: number;
  repeats: number;
  durationMinutes: number | null;
  roles: Record<OptimizationRole, RoleSetting>;
}
export interface VerificationResult {
  round: number;
  taskId: string;
  repeat: number;
  passed: boolean;
  regressionPassed: boolean;
  score: number;
  reason: string;
  answer: string;
  workspace: TreeVersion;
  checks: { command: string[]; ok: boolean; stdout: string; stderr: string }[];
}
export interface OptimizationRound {
  number: number;
  skill: TreeVersion;
  summary: string;
}
export interface OptimizationJob {
  version: 1;
  id: string;
  createdAt: number;
  snapshot: OptimizationSnapshot;
  settings: OptimizationSettings;
  plan: VerificationPlan | null;
  isPlanFrozen: boolean;
  agentVersions: Partial<Record<OptimizationRole, string>>;
  status: "draft" | "planning" | "running" | "interrupted" | "completed";
  stage: string;
  error: string | null;
  rounds: OptimizationRound[];
  results: VerificationResult[];
  logs: {
    role: OptimizationRole;
    round: number;
    text: string;
    prompt?: string;
    events?: unknown[];
  }[];
  elapsedMs: number;
  activeSince: number | null;
  isApplied: boolean;
}
