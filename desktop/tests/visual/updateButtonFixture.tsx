import { createStore } from "zustand";
import type { ComponentType } from "react";
import { BrowserAgentControlSettings } from "../../src/plugins/browser/service.ts";
import { apply as applyScheduledTasks } from "../../src/plugins/scheduledTasks/index.ts";
import type { Experiments } from "../../src/plugins/experiments/types.ts";
import { ExperimentsSettings } from "../../src/plugins/experiments/ui/ExperimentsSettings.tsx";
import type { UpdateState } from "../../src/plugins/updates/types.ts";
import {
  UpdateButton,
  UpdateController,
  UpdateSettings,
} from "../../src/plugins/updates/ui/DesktopUpdate.tsx";
import { createTestBrowserHost } from "../helpers/browserHost.ts";

const state = createStore<UpdateState>(() => ({
  snapshot: {
    transfer: new URLSearchParams(location.search).has("delta")
      ? {
          route: "delta",
          size: 31758543,
          received: 31758543,
          fullSize: 190155333,
        }
      : null,
    phase: "ready",
    currentVersion: "0.1.52",
    ready: {
      version: "0.1.53",
      published_at: "2026-11-20",
      notes: [
        "## 工作流",
        "",
        "- 节点审查可以从画布侧栏打开。",
        "- 流程图里的阶段可单独展开。",
        "- 工作流库可按名称和阶段查找。",
        "- 已运行的流程保留阶段执行记录。",
        "",
        "## 桌面",
        "",
        "- 更新后会保留你的项目和会话。",
        "- 信息流恢复图片缩略图。",
        "- 右栏增加已关闭标签的恢复入口。",
        "- 独立诊断窗口同步主题与界面字号。",
      ].join("\n"),
    },
    available: null,
    progress: 100,
    error: null,
    uploadError: null,
    sourceMessages: [],
    installed: true,
    preferences: {
      autoCheck: true,
      checkIntervalMinutes: 30,
      autoDownload: true,
      autoInstall: true,
      server: "",
      acceleration: true,
      contribute: true,
    },
  },
  initialization: { phase: "ready" },
  dialog: false,
  checking: false,
}));

const simulation = new URLSearchParams(location.search).get("transfer");
const initial = state.getState().snapshot!;
function simulate(value: number) {
  state.setState({
    snapshot:
      value > 100
        ? initial
        : {
            ...initial,
            ready: null,
            available: { ...initial.ready!, size: 19 * 1048576 },
            phase: value < 0 ? "download-error" : "downloading",
            error: value < 0 ? "网络连接失败" : null,
            progress: Math.max(0, value),
            downloadedBytes: Math.round(
              (19 * 1048576 * Math.max(0, value)) / 100,
            ),
            bytesPerSecond: 2516582,
          },
  });
}
if (simulation !== null) simulate(Number(simulation));
const updates = {
  download: () => {
    simulate(0);
    return Promise.resolve();
  },
  state,
  setDialog: (dialog: boolean) => {
    state.setState({ dialog });
    document.documentElement.dataset.updateDialog = String(dialog);
  },
  openExternal: (url: string) => {
    document.documentElement.dataset.openedUrl = url;
    return Promise.resolve();
  },
} satisfies Parameters<typeof UpdateButton>[0]["updates"];

export function UpdateButtonFixture() {
  if (simulation !== null)
    return (
      <section className="fixed inset-0 z-20 bg-base p-6 text-ink">
        <div className="@container/sidebar-header flex max-w-sm items-center gap-4 rounded-popover bg-surface p-4">
          <strong className="flex-1">AAW</strong>
          <UpdateButton updates={updates} />
          <UpdateButton updates={updates} compact />
        </div>
        <div className="mt-40 flex gap-4">
          {(
            [
              ["下载中", 46],
              ["校验中", 100],
              ["就绪", 101],
              ["失败", -1],
            ] as const
          ).map(([label, value]) => (
            <button key={label} onClick={() => simulate(value)}>
              {label}
            </button>
          ))}
        </div>
        <UpdateController
          updates={{ ...fixtureService, download: updates.download }}
          workbench={{
            hasExitWork: () => false,
            getExitWork: () => [],
            requestExit: () => Promise.resolve(false),
          }}
        />
      </section>
    );
  return (
    <section
      aria-label="应用更新"
      className="@container/sidebar-header bg-surface p-4"
    >
      <UpdateButton updates={updates} />
    </section>
  );
}

const noop = () => Promise.resolve();
const fixtureService: Parameters<typeof UpdateSettings>[0]["updates"] = {
  ...updates,
  watchIdle: () => () => {},
  reloadStatus: noop,
  check: noop,
  pause: noop,
  download: noop,
  savePreferences: (patch) => {
    const snapshot = state.getState().snapshot;
    if (snapshot)
      state.setState({
        snapshot: {
          ...snapshot,
          preferences: { ...snapshot.preferences, ...patch },
        },
      });
    return Promise.resolve();
  },
  install: () =>
    Promise.reject(new Error("The visual fixture does not install updates")),
  openFolder: noop,
};
export function UpdateSettingsFixture() {
  return <UpdateSettings updates={fixtureService} />;
}

export function SwitchSettingsFixture() {
  return (
    <>
      {TraySettings && <TraySettings />}
      <ExperimentsSettings
        store={experiments}
        change={(id, isOn) =>
          Promise.resolve(experiments.setState({ [id]: isOn }))
        }
      />
      <BrowserAgentControlSettings host={browser} />
    </>
  );
}

const experiments = createStore<Experiments>(() => ({ supervisor: true }));
let TraySettings: ComponentType | undefined;
if (new URLSearchParams(window.location.search).has("switch-settings")) {
  await applyScheduledTasks({
    host: {
      isNative: () => false,
      storage: { getItem: () => null },
      window: { setCloseToTray: async () => {} },
    },
    provide() {},
    effect(register: () => void, label?: string) {
      if (label !== "scheduledTasks:resources") register();
    },
    project: { sessions: {} },
    workbench: {
      registerExit: () => () => {},
      register(slot: string, spec: { View: ComponentType }) {
        if (slot === "settings") TraySettings = spec.View;
      },
    },
  } as unknown as Parameters<typeof applyScheduledTasks>[0]);
}

const browser = createTestBrowserHost();
