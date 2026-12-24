/** Supervisor 的设置：用哪个 Agent、做事准则、自己推进到什么程度、哪些项目不让看。 */
import { createStore } from "zustand/vanilla";

/** 配置键，要在 host/storage 登记。 */
export const settingsKey = "aaw-desktop/supervisor-settings.v1";

export interface SupervisorSettings {
  /** 第一次用时记下当时选中的 Agent，之后不随应用切换。 */
  readonly agentId: string;
  /** 为空时用 Agent 自己的默认模型。 */
  readonly model: string;
  /** 用户自己写的做事准则。 */
  readonly rules: string;
  /** 停用的预制段落。 */
  readonly disabled: readonly string[];
  /** 执行会话有变化时自己去看、自己接着推进。 */
  readonly isAuto: boolean;
  readonly dailyLimit: number;
  /** 不让它看的项目。 */
  readonly excluded: readonly string[];
  readonly notifyNeeds: boolean;
  readonly notifyDone: boolean;
  /** 运行记录留多少天；0 一直保留。 */
  readonly keepDays: number;
}

export const defaultSettings: SupervisorSettings = {
  agentId: "",
  model: "",
  rules: "",
  disabled: [],
  isAuto: true,
  dailyLimit: 60,
  excluded: [],
  notifyNeeds: true,
  notifyDone: true,
  keepDays: 90,
};

export function parseSettings(raw: string | null): SupervisorSettings {
  let value: Partial<Record<keyof SupervisorSettings, unknown>> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed === "object" && parsed !== null) value = parsed;
  } catch {
    // 设置坏了就用默认的。
  }
  const text = (input: unknown) => (typeof input === "string" ? input : "");
  const flag = (input: unknown, otherwise: boolean) =>
    typeof input === "boolean" ? input : otherwise;
  const count = (input: unknown, otherwise: number) =>
    typeof input === "number" && Number.isInteger(input) && input >= 0
      ? input
      : otherwise;
  const list = (input: unknown) =>
    Array.isArray(input)
      ? input.filter((item): item is string => typeof item === "string")
      : [];
  return {
    agentId: text(value.agentId),
    model: text(value.model),
    rules: text(value.rules),
    disabled: list(value.disabled),
    isAuto: flag(value.isAuto, defaultSettings.isAuto),
    dailyLimit: count(value.dailyLimit, defaultSettings.dailyLimit),
    excluded: list(value.excluded),
    notifyNeeds: flag(value.notifyNeeds, defaultSettings.notifyNeeds),
    notifyDone: flag(value.notifyDone, defaultSettings.notifyDone),
    keepDays: count(value.keepDays, defaultSettings.keepDays),
  };
}

export function createSettings(deps: {
  readonly read: () => string | null;
  readonly write: (raw: string) => Promise<void>;
}) {
  const store = createStore<SupervisorSettings>(() =>
    parseSettings(deps.read()),
  );
  let queue: Promise<unknown> = Promise.resolve();
  return {
    store,
    /** 存下了才生效。 */
    change(patch: Partial<SupervisorSettings>): Promise<void> {
      const saved = queue.then(async () => {
        const next = { ...store.getState(), ...patch };
        await deps.write(JSON.stringify(next));
        store.setState(next);
      });
      queue = saved.catch(() => undefined);
      return saved;
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettings>;
