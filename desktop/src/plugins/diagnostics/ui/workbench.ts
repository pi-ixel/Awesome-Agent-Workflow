import type { Context } from "cordis";
import { DatabaseIcon, StethoscopeIcon } from "../../../shared/ui/icons.tsx";
import { createResourceAnomalyMonitor } from "./ResourceAnomalyMonitor.tsx";
import { createStorageSettings } from "./StorageSettings.tsx";

export const name = "diagnostics-workbench";
export const inject = ["diagnostics", "workbench"];

export function apply(ctx: Context, options?: { pickStorageDirectory: () => Promise<string | null> }): void {
  const { diagnostics, workbench } = ctx;
  const openDiagnostics = () => diagnostics.open((details) => workbench.showToast({message:"无法打开诊断",details,variant:"danger",dedupeKey:"diagnostics-open"}));
  const storage = createStorageSettings(
    diagnostics.reader,
    () => workbench.navigation.getState().openSettingsTab("storage"),
    options?.pickStorageDirectory,
  );
  const anomalyMonitor = createResourceAnomalyMonitor(
    diagnostics.reader,
    openDiagnostics,
  );
  ctx.effect(() => anomalyMonitor.start(), "diagnostics:resource-anomaly-monitor");
  ctx.effect(() => workbench.register("rightHeaderIndicators", {
    id: "resource-anomaly", View: anomalyMonitor.Indicator,
  }));
  ctx.effect(() => workbench.register("overlays", {
    id: "resource-anomaly-modal", scope: "window", View: anomalyMonitor.Modal,
  }));
  ctx.effect(() => workbench.register("settings", {
    id: "storage", label: "存储", order: 20, Icon: DatabaseIcon, View: storage.Settings,
  }));
  ctx.effect(() => workbench.register("overlays", {
    id: "storage-monitor", scope: "sidebar", View: storage.Monitor,
  }));
  ctx.effect(() =>
    workbench.register("helpItems", {
      id: "diagnostics",
      label: "打开诊断",
      Icon: StethoscopeIcon,
      run: openDiagnostics,
    }),
  );
}
