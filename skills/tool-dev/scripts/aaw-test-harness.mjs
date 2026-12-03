/**
 * AAW 个人工具零依赖测试基座（供 .aaw-tests/ 回归测试复用）。
 *
 * 提供：
 * 1. createAawMock() —— 按契约代际 v3 模拟全部 window.aaw* 接口与配额边界；
 * 2. runGherkin()    —— 轻量 Given/When/Then 场景执行器；
 * 3. runMonteCarlo() —— 可复现随机种子的用户行为蒙特卡洛模拟引擎。
 */

const STORE_VALUE_LIMIT = 256 * 1024;
const STORE_TOTAL_LIMIT = 5 * 1024 * 1024;
const CLIPBOARD_LIMIT = 1024 * 1024;
const ACTION_RESULT_LIMIT = 8 * 1024 * 1024;

function utf8Bytes(value) {
  return new TextEncoder().encode(
    typeof value === "string" ? value : JSON.stringify(value),
  ).length;
}

/** 创建符合 AAW 契约 v3 的宿主能力 Mock。 */
export function createAawMock(options = {}) {
  const settings = Object.freeze({ ...(options.settings ?? {}) });
  const privateMap = new Map();
  const sharedMap = new Map();
  const secretMap = new Map();
  const busListeners = new Map();
  const dropListeners = [];
  const scheduleListeners = [];
  let clipboardText = options.clipboardText ?? "";
  let keepAliveReason = null;
  let scheduleSeconds = null;
  const notifications = [];

  function makeStore(map) {
    return {
      async get(key) {
        return map.has(key) ? structuredClone(map.get(key)) : undefined;
      },
      async set(key, value) {
        const encoded = utf8Bytes(value);
        if (encoded > STORE_VALUE_LIMIT) {
          throw new Error(`单值超过 256 KB 上限（${encoded} 字节）`);
        }
        let total = encoded;
        for (const [k, v] of map.entries()) {
          if (k !== key) total += utf8Bytes(v);
        }
        if (total > STORE_TOTAL_LIMIT) {
          throw new Error(`存储总量超过 5 MB 上限（${total} 字节）`);
        }
        map.set(key, structuredClone(value));
      },
      async delete(key) {
        map.delete(key);
      },
      async keys() {
        return [...map.keys()];
      },
    };
  }

  const aawStore = {
    ...makeStore(privateMap),
    scope(name) {
      if (name !== "shared") {
        throw new Error('目前只支持 "shared" 作用域。');
      }
      return makeStore(sharedMap);
    },
  };

  const aawSecrets = {
    async get(key) {
      return secretMap.has(key) ? secretMap.get(key) : undefined;
    },
    async set(key, value) {
      secretMap.set(key, String(value));
    },
    async delete(key) {
      secretMap.delete(key);
    },
  };

  const aawClipboard = {
    async readText() {
      return clipboardText;
    },
    async writeText(text) {
      const str = String(text ?? "");
      if (utf8Bytes(str) > CLIPBOARD_LIMIT) {
        throw new Error("剪切板文本超过 1 MB 上限");
      }
      clipboardText = str;
    },
    async readImage() {
      return null;
    },
    async writeImage() {
      return true;
    },
  };

  const aawFiles = {
    async open(opts = {}) {
      if (typeof options.onOpenFile === "function") {
        return options.onOpenFile(opts);
      }
      return null;
    },
    async save(name, data) {
      if (typeof options.onSaveFile === "function") {
        return options.onSaveFile(name, data);
      }
      return true;
    },
    onDrop(cb) {
      dropListeners.push(cb);
      return () => {
        const idx = dropListeners.indexOf(cb);
        if (idx >= 0) dropListeners.splice(idx, 1);
      };
    },
    async read(token) {
      if (typeof options.onReadDrop === "function") {
        return options.onReadDrop(token);
      }
      throw new Error(`未知拖放令牌：${token}`);
    },
  };

  const aawSystem = {
    async info() {
      return {
        platform: "win32",
        arch: "x64",
        osVersion: "10.0.26200",
        cpus: 8,
        totalMemory: 16 * 1024 ** 3,
        freeMemory: 8 * 1024 ** 3,
        homedir: "C:\\Users\\mock",
        tmpdir: "C:\\Temp",
      };
    },
    async disk() {
      return { total: 500 * 1024 ** 3, free: 200 * 1024 ** 3 };
    },
  };

  const aawLifecycle = {
    async notify(title, body = "") {
      notifications.push({ title: String(title), body: String(body) });
      return true;
    },
    async keepAlive({ reason } = {}) {
      if (!reason || !String(reason).trim()) {
        throw new Error("keepAlive 需要说明 reason");
      }
      keepAliveReason = String(reason);
      return true;
    },
    async schedule(seconds) {
      if (typeof seconds !== "number" || seconds < 60) {
        throw new Error("定时唤醒至少 60 秒。");
      }
      scheduleSeconds = seconds;
      return true;
    },
    onSchedule(cb) {
      scheduleListeners.push(cb);
    },
  };

  const aawContext = {
    selection: options.selection ?? "",
    origin: options.origin ?? "launcher",
    async probe() {
      return { selection: options.selection ?? "", origin: options.origin ?? "launcher" };
    },
  };

  const aawBus = {
    async emit(topic, payload) {
      const list = busListeners.get(topic) ?? [];
      for (const fn of [...list]) fn(payload);
    },
    on(topic, cb) {
      const list = busListeners.get(topic) ?? [];
      list.push(cb);
      busListeners.set(topic, list);
      return () => {
        const cur = busListeners.get(topic) ?? [];
        const idx = cur.indexOf(cb);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
  };

  return {
    globals: {
      aawSettings: settings,
      aawStore,
      aawSecrets,
      aawClipboard,
      aawFiles,
      aawSystem,
      aawLifecycle,
      aawContext,
      aawBus,
    },
    inspect: () => ({
      privateStore: Object.fromEntries(privateMap),
      sharedStore: Object.fromEntries(sharedMap),
      secrets: Object.fromEntries(secretMap),
      clipboardText,
      keepAliveReason,
      scheduleSeconds,
      notifications: [...notifications],
    }),
  };
}

/** 校验单次 aawActions 调用返回值是否满足契约上限（≤ 8 MB 且可 JSON 序列化）。 */
export function assertActionResult(result) {
  const bytes = utf8Bytes(result ?? null);
  if (bytes > ACTION_RESULT_LIMIT) {
    throw new Error(`动作返回超过 8 MB 上限（${bytes} 字节）`);
  }
}

/** 执行一组 Gherkin 场景，返回结构化结果。 */
export async function runGherkin(scenarios) {
  const passed = [];
  const failed = [];
  for (const scenario of scenarios) {
    try {
      await scenario.run();
      passed.push(scenario.name);
    } catch (error) {
      failed.push({
        name: scenario.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { total: scenarios.length, passed, failed, ok: failed.length === 0 };
}

/** 确定性伪随机数生成器（LCG），确保蒙特卡洛失败用例可按 seed 复现。 */
function createRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * 执行用户行为蒙特卡洛模拟。
 * @param {{ seed?: number, steps?: number, actions: Array<{ name: string, run: (rng: () => number, step: number) => Promise<void> | void }>, invariant?: (step: number) => Promise<void> | void }} config
 */
export async function runMonteCarlo({
  seed = 20261130,
  steps = 100,
  actions,
  invariant,
}) {
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new Error("runMonteCarlo 至少需要一个动作");
  }
  const rng = createRng(seed);
  const trace = [];
  for (let step = 0; step < steps; step++) {
    const picked = actions[Math.floor(rng() * actions.length)];
    trace.push(picked.name);
    try {
      await picked.run(rng, step);
      if (invariant) await invariant(step);
    } catch (error) {
      return {
        ok: false,
        seed,
        completedSteps: step,
        failedAction: picked.name,
        trace: trace.slice(-15),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { ok: true, seed, completedSteps: steps };
}
