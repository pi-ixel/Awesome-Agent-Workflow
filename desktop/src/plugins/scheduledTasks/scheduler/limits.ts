/** 自动任务的运行限制：没人看着时，次数、失败和时长都要有个头。 */

export interface TaskLimits {
  /** 一小时内最多自动启动几次。 */
  readonly hourlyRuns: number;
  /** 连续失败几次后暂停。 */
  readonly failures: number;
  /** 一次最多运行多久，不含等人授权的时间。 */
  readonly runMinutes: number;
  /** 一次最多等人多久。 */
  readonly waitMinutes: number;
}

interface LimitField {
  readonly label: string;
  readonly unit: string;
  readonly help: string;
  readonly initial: number;
  readonly max: number;
}

export const limitFields: Readonly<Record<keyof TaskLimits, LimitField>> = {
  hourlyRuns: {
    label: "每小时最多运行", unit: "次", initial: 10, max: 100,
    help: "一小时内自动启动 Agent 的次数上限。到了就暂停任务并通知你，之后收到的先存着，点继续后接着处理。用来防止内容太频繁，或 Agent 的结果又触发自己。",
  },
  failures: {
    label: "连续失败后暂停", unit: "次", initial: 3, max: 20,
    help: "连续失败这么多次就暂停任务并通知你，例如模型额度用完、登录失效。中间成功一次会重新计数。",
  },
  runMinutes: {
    label: "单次最长运行", unit: "分钟", initial: 60, max: 1440,
    help: "一次运行超过这个时间就停止 Agent，记为失败。等你授权的时间不算在内。",
  },
  waitMinutes: {
    label: "最长等待授权", unit: "分钟", initial: 120, max: 1440,
    help: "Agent 停下来等你授权或回答的时间上限。等得久会先通知你一次，超过上限就结束这次运行，记为失败，让后面的任务能继续。",
  },
};

export const limitKeys = Object.keys(limitFields) as readonly (keyof TaskLimits)[];

/** 没设过或超出范围的，用默认值和边界补齐。 */
export function limitsOf(limits: Partial<TaskLimits> | undefined): TaskLimits {
  const read = (key: keyof TaskLimits) => {
    const value = limits?.[key];
    const { initial, max } = limitFields[key];
    return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(1, Math.round(value))) : initial;
  };
  return { hourlyRuns: read("hourlyRuns"), failures: read("failures"), runMinutes: read("runMinutes"), waitMinutes: read("waitMinutes") };
}

const minute = 60_000;
/** 等人这么久还没人理，先提醒一次。 */
const remindAfter = 10 * minute;

/** 给一次运行计时：运行和等人各算各的，哪个用完就叫停。 */
export function guardRun(limits: TaskLimits, onLongWait: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const left = { run: limits.runMinutes * minute, wait: limits.waitMinutes * minute };
  const reasons = {
    run: `运行超过 ${limits.runMinutes} 分钟，已停止`,
    wait: `等你授权超过 ${limits.waitMinutes} 分钟，已结束`,
  };
  let phase: keyof typeof left = "run";
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reminder: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
  });
  expired.catch(() => {});
  const stop = () => {
    clearTimeout(timer);
    clearTimeout(reminder);
  };
  const enter = (next: keyof typeof left) => {
    phase = next;
    since = Date.now();
    timer = setTimeout(() => { stop(); controller.abort(new Error(reasons[next])); }, Math.max(0, left[next]));
    if (next === "wait" && left.wait > remindAfter) reminder = setTimeout(onLongWait, remindAfter);
  };
  enter("run");
  return {
    signal,
    expired,
    setWaiting(isWaiting: boolean) {
      const next = isWaiting ? "wait" : "run";
      if (signal.aborted || next === phase) return;
      stop();
      left[phase] -= Date.now() - since;
      enter(next);
    },
    stop,
  };
}
