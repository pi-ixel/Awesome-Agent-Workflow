export type IndexProgress = {
  phase: "scanning" | "indexing" | "ready" | "partial" | "failed" | "cancelled" | "invalidated" | "idle";
  catalogEpoch?: number | null;
  planned: number;
  mapperCandidates?: number;
  memoryDeferred?: number;
  databaseBytes?: number | null;
  indexed: number;
  analyzed: number;
  elapsedMs: number;
  error?: string;
};
export type IndexCommand = {
  (op: "indexStart" | "indexStatus" | "indexCancel"): Promise<IndexProgress>;
  subscribeInvalidation?: (notify: () => void) => () => void;
};
type Snapshot = {
  data?: IndexProgress;
  issue?: string;
  cancel?: () => void;
  stopping?: boolean;
};

// 进度独立订阅，避免半秒一次的状态回执使全部编辑器重新渲染。
let snapshot: Snapshot | undefined;
const listeners = new Set<() => void>();
function publish(next?: Snapshot) {
  snapshot = next;
  for (const notify of listeners) notify();
}

function running(data: IndexProgress) {
  return data.phase === "scanning" || data.phase === "indexing";
}

// 一个授权只保留一条请求链。关闭与换项目由宿主 release 终止旧任务，
// UI 先同步失效；清理和切换语言则必须先确认同一授权的后台任务已停止。
function track(command: IndexCommand) {
  let ticket = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let starting: Promise<void> | undefined;
  let stopping: Promise<boolean> | undefined;
  let active = false;
  let suppressed = false;
  let enabled = false;
  let disposed = false;
  const detach = command.subscribeInvalidation?.(stale);
  function dispose() {
    disposed = true;
    invalidate();
    detach?.();
  }
  function stale() {
    if (disposed || suppressed || !enabled || stopping) return;
    const version = invalidate();
    active = true;
    publish({
      data: { phase: "invalidated", analyzed: 0, indexed: 0, planned: 0, elapsedMs: 0 },
      cancel: cancelAt(version),
    });
    // 等输入停顿再发起一次。已有启动请求必须先落地，取消和换项目可废弃排队请求。
    timer = setTimeout(() => {
      starting = Promise.resolve(starting).then(() => sample(version, "indexStart"));
    }, 750);
  }
  function invalidate() {
    clearTimeout(timer);
    return ++ticket;
  }
  function cancelAt(version: number) {
    return () => {
      if (ticket === version) void stop(true);
    };
  }
  async function sample(version: number, op: "indexStart" | "indexStatus") {
    if (ticket !== version) return;
    try {
      const data = await command(op);
      if (ticket !== version) return;
      if (data.phase === "invalidated") {
        stale();
        return;
      }
      active = running(data);
      if (data.phase === "cancelled") suppressed = true;
      if (active) {
        timer = setTimeout(() => void sample(version, "indexStatus"), 500);
        publish({ data, cancel: cancelAt(version) });
      } else {
        publish({ data });
      }
    } catch {
      if (ticket === version)
        publish({ issue: "未能确认后台索引状态", cancel: cancelAt(version) });
    }
  }
  function start(mask: number, rebuild = false) {
    if (rebuild) suppressed = false;
    if (suppressed || active || stopping) return;
    const version = invalidate();
    publish();
    enabled = !!(mask & 7);
    if (!enabled) return;
    active = true;
    starting = sample(version, "indexStart");
  }
  async function confirmStop(version: number) {
    try {
      // 若启动尚未返回，避免取消先于启动到达宿主。无需等待在途的只读轮询。
      await starting;
      if (ticket !== version) return false;
      const data = await command("indexCancel");
      if (ticket !== version) return false;
      if (data.phase !== "cancelled" && data.phase !== "idle" &&
          data.phase !== "ready" && data.phase !== "partial") throw Error("尚未停止");
      active = false;
      publish({ data });
      return true;
    } catch {
      if (ticket === version)
        publish({ issue: "未能确认后台索引已停止", cancel: cancelAt(version) });
      return false;
    } finally {
      if (ticket === version) stopping = undefined;
    }
  }
  function stop(manual: boolean): Promise<boolean> {
    enabled = false;
    if (manual) suppressed = true;
    if (stopping) return stopping;
    if (!active) return Promise.resolve(true);
    const version = invalidate();
    stopping = confirmStop(version);
    publish({ data: snapshot?.data, stopping: true });
    return stopping;
  }
  return { command, start, stop, dispose };
}

let task: ReturnType<typeof track> | undefined;
export const indexProgress = {
  read: () => snapshot,
  subscribe: (notify: () => void) => {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  },
  bind(command?: IndexCommand, mask = 0) {
    if (task?.command === command) return;
    task?.dispose();
    task = command ? track(command) : undefined;
    if (task) task.start(mask);
    else publish();
  },
  owns: (command?: IndexCommand) => !!command && task?.command === command,
  available: () => !!task,
  suspend: (manual: boolean) => task?.stop(manual) ?? Promise.resolve(true),
  resume: (mask: number, rebuild = false) => task?.start(mask, rebuild),
  cleared: () => publish(),
};

export function indexSummary(value: Snapshot) {
  if (value.stopping) return "正在取消后台索引…";
  const p = value.data;
  if (!p) return value.issue ?? "未能确认后台索引状态";
  const elapsed = (p.elapsedMs / 1000).toFixed(1) + " 秒";
  if (p.phase === "scanning") return "正在扫描文件 · " + elapsed;
  if (p.phase === "invalidated") return "文件已变化，等待更新索引";
  if (p.phase === "idle") return "当前没有可索引的源文件";
  const phase = {
    indexing: "正在索引", ready: "索引已就绪", partial: "索引覆盖不完整",
    cancelled: "已取消后台索引", failed: "后台索引失败",
  }[p.phase];
  const count = p.planned ? p.analyzed + "/" + p.planned : p.analyzed;
  const deferred = p.mapperCandidates
    ? " · 含 " + p.mapperCandidates + " 个 Mapper XML 候选"
    : "";
  const size = typeof p.databaseBytes === "number" && Number.isSafeInteger(p.databaseBytes) && p.databaseBytes >= 0
    ? " · 索引库 " + (p.databaseBytes / 1e6).toFixed(2) + " MB"
    : "";
  const reason = p.phase === "failed" ? " · " + failureHint(p.error)
    : p.phase === "partial" && p.memoryDeferred
      ? " · " + p.memoryDeferred + " 份文件因分析内存不足暂未完成"
      : "";
  return phase + reason + deferred + " · 已分析 " + count + " 份，可复用 " + p.indexed + " 份 · " + elapsed + size;
}

// Never render a raw host error: it may include paths and system details.
function failureHint(error?: string) {
  if (error === "本地索引初始化资源暂时不足") return "初始化索引时资源暂时不足，请稍后重试";
  if (error === "diskAdmission") return "索引所在磁盘的可用空间不足，请释放空间后重试";
  if (error === "sqliteWrite") return "索引数据库写入失败，请检查索引目录后重试";
  if (error === "storage") return "索引存储不可用，请检查索引目录后重试";
  if (error?.startsWith("本地索引未完成，缓存卷可用空间或内存预算不足"))
    return "磁盘空间或内存预算不足，请释放资源后重试";
  if (error?.startsWith("监听不可用")) return "无法监听文件变化，请重新打开项目";
  if (error?.startsWith("无法使用本地索引")) return "请检查索引目录权限、可用空间和其他运行实例";
  if (error === "等待编辑器完成磁盘版本交接") return "请等待文件保存完成后重试";
  return "当前项目的索引未完成，请在管理索引中检查";
}

/** Compact status shared by the editor preference and toolbar. */
export function indexCaption(value: Snapshot) {
  const p = value.data;
  if (value.stopping || !p || p.phase === "scanning" || p.phase === "invalidated" || p.phase === "idle")
    return indexSummary(value);
  if (p.phase === "indexing") return p.planned > 0 && p.indexed >= 0 && p.indexed <= p.planned
    ? "正在建立索引 · " + p.indexed + " / " + p.planned : "正在建立索引";
  if (p.phase === "ready") return "索引已就绪";
  if (p.phase === "partial") return "索引覆盖不完整";
  if (p.phase === "cancelled") return "已取消后台索引";
  return "后台索引失败";
}
