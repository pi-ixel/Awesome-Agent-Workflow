import type { ComponentType } from "react";
import type { StoreApi } from "zustand";
import type { NativeSkill, SkillQuery } from "../host/types.ts";
import type {
  OptimizationJob,
  OptimizationSettings,
  VerificationPlan,
} from "./types.ts";
import type {} from "cordis";
declare module "cordis" {
  interface Context {
    optimization: OptimizationService;
  }
}
export interface OptimizationState {
  jobs: OptimizationJob[];
  selectedId: string | null;
  draftTarget: { skill: NativeSkill; query: SkillQuery } | null;
  error: string | null;
  isReady: boolean;
  isWorking: boolean;
  permission: {
    title: string;
    options: { optionId: string; name: string }[];
  } | null;
}
export interface OptimizationService {
  readonly state: StoreApi<OptimizationState>;
  View: ComponentType;
  create(
    this: void,
    skill: NativeSkill,
    query: SkillQuery,
    material: string | null,
    settings: OptimizationSettings,
  ): Promise<void>;
  plan(this: void, id: string): Promise<void>;
  savePlan(this: void, id: string, plan: VerificationPlan): Promise<void>;
  start(this: void, id: string, planText?: string): Promise<void>;
  stop(this: void): Promise<void>;
  apply(this: void, id: string, round: number): Promise<void>;
  restore(this: void, id: string): Promise<void>;
  respondPermission(this: void, optionId: string | null): void;
  select(this: void, id: string | null): void;
  shortcut(this: void, skill: NativeSkill, query: SkillQuery): void;
  onNavigate(this: void, listener: () => void): () => void;
  shutdown(this: void): Promise<void>;
}
