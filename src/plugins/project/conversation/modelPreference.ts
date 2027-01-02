import { projectStorage } from "../lifecycle/persistence.ts";

const key = (agentId: string) => `aaw.modelPreference.${agentId}`;

export function preferredModel(agentId: string): string | null {
  try {
    return projectStorage.getItem(key(agentId));
  } catch {
    return null;
  }
}

export function rememberModel(agentId: string, modelId: string): void {
  try {
    projectStorage.setItem(key(agentId), modelId);
  } catch {
    // A storage failure must not roll back a confirmed model change.
  }
}
