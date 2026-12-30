/** 实验性功能的开关，默认都关闭。 */
export type ExperimentId = "supervisor";

export type Experiments = Readonly<Record<ExperimentId, boolean>>;

export const defaultExperiments: Experiments = { supervisor: false };

export function parseExperiments(raw: string | null): Experiments {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    if (typeof value !== "object" || value === null) return defaultExperiments;
    const record = value as Record<string, unknown>;
    return { supervisor: record.supervisor === true };
  } catch {
    return defaultExperiments;
  }
}
