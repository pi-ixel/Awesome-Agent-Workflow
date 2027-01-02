/**
 * 年度回顾（Wrapped）插件：纯本地读取本机用量与代码变更日志，
 * 提供全屏撞色故事流、4 个定制 Canvas 交互图与脱敏高清 Bento 分享卡。
 */
import type { Context } from "cordis";
import {
  defaultWrappedYear,
  isWrappedSeason,
} from "./model/report.ts";
import { createWrappedStore, type WrappedStore } from "./model/store.ts";
import type { WrappedService } from "./service.ts";
import type { WrappedReport } from "./types.ts";
import { createWrappedOverlay } from "./ui/WrappedOverlay.tsx";
import { createWrappedRailAction } from "./ui/WrappedRailAction.tsx";

export const name = "wrapped";
export const inject = ["host"];

const SEEN_STORAGE_KEY = "aaw-desktop/wrapped/seen-year.v1";

interface WrappedRuntime {
  readonly store: WrappedStore;
  readonly service: WrappedService;
  savePng(defaultFileName: string, dataUrl: string): Promise<boolean>;
}

const runtimes = new WeakMap<WrappedService, WrappedRuntime>();

function parseSeenYear(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function apply(ctx: Context): void {
  const { storage, dialogs } = ctx.host;
  const initialYear = defaultWrappedYear();
  const seenYear = parseSeenYear(storage.getItem(SEEN_STORAGE_KEY));
  const store = createWrappedStore(initialYear, seenYear);

  async function readReport(year?: number): Promise<WrappedReport | null> {
    const managed = storage.managed;
    if (!managed?.available()) return null;
    const targetYear = year ?? defaultWrappedYear();
    return managed.request<WrappedReport>("wrapped_read_report", {
      year: targetYear,
    });
  }

  async function load(targetYear: number): Promise<void> {
    store.setState({
      isLoading: true,
      error: "",
      year: targetYear,
    });
    try {
      const report = await readReport(targetYear);
      if (!report) {
        store.setState({
          isLoading: false,
          report: null,
          error: "年度回顾需要在桌面应用环境中读取本机统计数据。",
        });
        return;
      }
      store.setState({
        isLoading: false,
        report,
        error: "",
      });
    } catch (error) {
      store.setState({
        isLoading: false,
        error: String(error),
      });
    }
  }

  const service: WrappedService = {
    async open(year?: number) {
      const targetYear = year ?? defaultWrappedYear();
      storage.setItem(SEEN_STORAGE_KEY, String(targetYear));
      store.setState({
        isOpen: true,
        year: targetYear,
        seenYear: targetYear,
      });
      await load(targetYear);
    },
    close() {
      store.setState({ isOpen: false });
    },
    readReport,
    isSeason(now?: Date) {
      return isWrappedSeason(now);
    },
    hasUnread(now?: Date) {
      if (!isWrappedSeason(now)) return false;
      const targetYear = defaultWrappedYear(now);
      return store.getState().seenYear !== targetYear;
    },
    subscribe(listener) {
      return store.subscribe(listener);
    },
  };

  async function savePng(
    defaultFileName: string,
    dataUrl: string,
  ): Promise<boolean> {
    const managed = storage.managed;
    if (!managed?.available()) return false;
    const path = await dialogs.saveFile({
      defaultPath: defaultFileName,
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });
    if (!path) return false;
    await managed.request<void>("wrapped_save_png", {
      path,
      dataBase64: dataUrl,
    });
    return true;
  }

  runtimes.set(service, { store, service, savePng });
  ctx.effect(
    () => () => {
      runtimes.delete(service);
    },
    "wrapped:resources",
  );
  ctx.provide("wrapped", service);
}

/** 工作台 UI 注册：挂入全屏窗口级浮层与侧边栏礼盒入口。 */
export function installWorkbench(ctx: Context): Promise<void> {
  ctx.inject(["wrapped", "workbench"], function wrappedWorkbench(scoped) {
    const runtime = runtimes.get(scoped.wrapped);
    if (!runtime) return;
    const Overlay = createWrappedOverlay({
      store: runtime.store,
      onClose: () => runtime.service.close(),
      onRetry: () => {
        void runtime.service.open(runtime.store.getState().year);
      },
      onSavePng: (defaultFileName, dataUrl) =>
        runtime.savePng(defaultFileName, dataUrl),
    });
    const RailAction = createWrappedRailAction({
      store: runtime.store,
      onOpen: () => {
        void runtime.service.open();
      },
    });
    scoped.effect(() => {
      const releaseOverlay = scoped.workbench.register("overlays", {
        id: "wrapped-story",
        scope: "window",
        View: Overlay,
      });
      const releaseRail = scoped.workbench.register("activityRailActions", {
        id: "wrapped-gift",
        order: 10,
        View: RailAction,
      });
      return () => {
        releaseRail();
        releaseOverlay();
      };
    });
  });
  return Promise.resolve();
}
