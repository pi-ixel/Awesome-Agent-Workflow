export type OptimizationRole = "optimizer" | "executor" | "evaluator";
export interface OptimizationModel {
  id: string;
  name: string;
  isDefault: boolean;
}
export interface TreeVersion {
  path: string;
  digest: string;
}
export interface OptimizationSnapshot {
  id: string;
  name: string;
  original: string;
  baseline: TreeVersion;
  material: TreeVersion;
}
export interface OptimizationFile {
  path: string;
  before: string | null;
  after: string | null;
  isBinary: boolean;
}
export interface IsolatedConfiguration {
  id: string;
  profile: string;
  environment: Record<string, string>;
}
export interface OptimizationHost {
  models(provider: string): Promise<OptimizationModel[]>;
  create(input: {
    query: { provider: string; profile: string | null; projects: string[] };
    skill: { path: string; revision: string };
    material: string | null;
    modelIds: string[];
  }): Promise<OptimizationSnapshot>;
  fork(
    id: string,
    from: string,
    purpose: "candidate" | "workspace",
  ): Promise<TreeVersion>;
  inspect(id: string, path: string): Promise<TreeVersion>;
  artifacts(
    id: string,
    path: string,
  ): Promise<{ path: string; text: string | null; notice?: string | null }[]>;
  diff(id: string, path: string): Promise<OptimizationFile[]>;
  configure(input: {
    id: string;
    role: OptimizationRole;
    modelId: string;
    skill: string | null;
  }): Promise<IsolatedConfiguration>;
  release(id: string, configurationId: string): Promise<void>;
  apply(id: string, candidate: TreeVersion): Promise<void>;
  restore(id: string): Promise<void>;
  load(): Promise<unknown[]>;
  save(id: string, value: unknown): Promise<void>;
}
