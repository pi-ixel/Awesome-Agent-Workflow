import { insidePath, isRemoteProjectPath, normalizePath } from "./panelPaths.ts";

// 这里只限定 Mapper 输入范围；命名空间、语句与 Java 方法的关系由语言服务确认。
export function isMapperXml(root: string, file: string) {
  if (!root || !file.endsWith(".xml") || isRemoteProjectPath(file) ||
      !insidePath(root, file) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(file)) return false;
  const relative = normalizePath(file).slice(normalizePath(root).replace(/\/$/, "").length + 1);
  return !/[#%]/.test(relative) && !relative.endsWith("/pom.xml") &&
    /(?:^|\/)src\/(?:main|test)\/resources\/mapper\/.+\.xml$/.test(relative);
}

import { indexProgress, type IndexCommand } from "./indexProgress.ts";

export type IndexStatus = {
  allowed: boolean;
  supported: boolean;
  persistent?: boolean;
  indexPath?: string | null;
  storageError?: string | null;
  mask: number;
  loaded: number;
  files: number;
  stats: [number, number, number] | null;
  quotaFailed?: boolean;
  treeBytes?: number | null;
  parses?: number[] | null;
  used: number;
};
type Action = "status" | "flags" | "clear";
type Host = {
  run: (action: Action, mask?: number) => Promise<IndexStatus>;
  queries: (next?: string[]) => string[];
  rebuild: () => Promise<{
    complete: boolean;
    indexed: number;
    analyzed?: number;
    planned?: number;
    persistent?: boolean;
    limited?: boolean;
  }>;
};
let host: Host | undefined;
const initial = {
  shift: true,
  preview: false,
  temp: true,
  inline: true,
  gutter: true,
};
const storageKey = "aaw.code-navigation.options.v1";
function preferences() {
  const defaults = { ...initial, mask: 15 };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (!saved || typeof saved !== "object") return defaults;
    for (const key of Object.keys(initial) as (keyof typeof initial)[]) {
      const value: unknown = Reflect.get(saved, key);
      if (typeof value === "boolean") defaults[key] = value;
    }
    if ("mask" in saved && typeof saved.mask === "number" &&
        Number.isInteger(saved.mask) && saved.mask >= 0 && saved.mask < 16)
      defaults.mask = saved.mask;
  } catch {
    // 受限窗口无法读取存储时使用默认值。
  }
  return defaults;
}
function persist() {
  const { shift, preview, temp, inline, gutter, mask } = state;
  try {
    localStorage.setItem(storageKey, JSON.stringify({ shift, preview, temp, inline, gutter, mask }));
  } catch {
    // 存储不可用时保留当前窗口的设置。
  }
}
let state = {
  ...preferences(),
  busy: false,
  error: "",
  notice: "",
  status: undefined as IndexStatus | undefined,
  revision: 0,
  binding: 0,
};
const listeners = new Set<() => void>();
function update(patch: Partial<typeof state>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}
let request = 0;
async function run(action: Action, mask?: number, rebuild = false, master = false) {
  const target = host;
  if (!target || state.busy) return false;
  const id = ++request;
  if (master && !mask) indexProgress.bind();
  if (action !== "status") update({ busy: true, error: "", notice: "", ...(master && { status: undefined }) });
  try {
    const binding = state.binding;
    if (!master && action !== "status" && indexProgress.available()) {
      const stopped = await indexProgress.suspend(action === "clear");
      if (id !== request) return false;
      if (!stopped) throw Error("后台索引未停止");
    }
    let status = await target.run(action, mask);
    if (id !== request) return false;
    if (master) {
      // 总开关关闭时宿主暂用 0，绝不覆盖用户原有的语言偏好。
      if (status.mask !== mask) throw Error("未应用语言设置");
      update({ revision: state.revision + 1 });
      return true;
    }
    let notice = "";
    if ((rebuild || action === "clear") && binding !== state.binding)
      throw Error("工作区已切换");
    if (rebuild && !indexProgress.available()) {
      const result = await target.rebuild();
      if (id !== request) return false;
      if (binding !== state.binding) throw Error("工作区已切换");
      status = await target.run("status");
      notice = result.analyzed !== undefined
        ? result.complete
          ? `已重建 ${result.indexed} 份文件索引`
          : result.persistent
            ? `已分析 ${result.analyzed} 份文件，可复用 ${result.indexed} 份。索引覆盖不完整。`
            : `已分批分析 ${result.analyzed} 份文件。未保留完整索引，查询时会按需读取。`
        : result.limited
        ? "工作树超出单次重建预算，已停止复用旧索引，将按需读取。"
        : result.indexed === 0
          ? "没有可重建的已保存文件"
          : result.complete
            ? "已重新分析 " + result.indexed + " 个文件"
            : "已重建可分析部分，覆盖不完整";
    } else if (action === "clear") {
      indexProgress.cleared();
      if (rebuild) indexProgress.resume(status.mask, true);
      else notice = "已停止复用当前项目的旧索引，下次查询时重新生成。";
    }
    if (id !== request) return false;
    update({
      status,
      mask: status.mask,
      error: "",
      notice: action === "status" ? state.notice : notice,
      revision: state.revision + Number(action !== "status"),
    });
    if (action === "flags") {
      persist();
      indexProgress.resume(status.mask);
    }
    return true;
  } catch {
    if (id === request)
      update({
        status: undefined,
        error:
          "无法确认索引状态或操作未完成，请检查工作区授权和本地缓存权限后重试。",
      });
    return false;
  } finally {
    if (id === request && state.busy) update({ busy: false });
  }
}
export const codeOptions = {
  read: () => state,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  changed: (command?: IndexCommand) => {
    request++;
    indexProgress.bind(command, state.mask);
    update({ binding: state.binding + 1, status: undefined, notice: "", error: "", busy: false });
  },
  attach: (service: Host) => {
    host = service;
    return () => {
      if (host === service) {
        host = undefined;
        indexProgress.bind();
        request++;
        update({ status: undefined, busy: false, notice: "", error: "" });
      }
    };
  },
  available: () => !!host,
  queries: (next?: string[]) => host?.queries(next) ?? [],
  set: (key: keyof typeof initial, enabled: boolean) => {
    update({ [key]: enabled });
    persist();
  },
  run: (action: Action, mask?: number, rebuild = false) => run(action, mask, rebuild),
  syncEnabled: (enabled: boolean) => run("flags", enabled ? state.mask : 0, false, true),
  http: () => (state.mask & 11) === 11,
  allows: (file: string, root?: string) =>
    !!(state.mask & (/\.java$/i.test(file) || (root && isMapperXml(root, file)) ? 1 : /\.rs$/i.test(file) ? 4 : 2)),
};
