/**
 * 实验性功能：默认关闭，在设置里手动打开。
 *
 * - 这里只管开关和设置页；打开后由启动装配装上对应插件，关闭时卸载，不用重启；
 * - 卸载只收起入口和后台工作，插件自己的记录留着，再打开接着用。
 */
import type { Context } from "cordis";
import { createElement } from "react";
import { createStore } from "zustand/vanilla";
import {
  flushNativeConfiguration,
  nativeConfigurationStatus,
} from "../host/service.ts";
import { SparklesIcon } from "../../shared/ui/icons.tsx";
import type { ExperimentsService } from "./service.ts";
import { parseExperiments, type Experiments } from "./types.ts";
import { ExperimentsSettings } from "./ui/ExperimentsSettings.tsx";

export const name = "experiments";
export const inject = ["host", "workbench"];

const storageKey = "aaw-desktop/experiments.v1";

export function apply(ctx: Context) {
  const { host, workbench } = ctx;
  const store = createStore<Experiments>(() =>
    parseExperiments(host.storage.getItem(storageKey)),
  );
  let disposed = false;

  const change: ExperimentsService["change"] = async (id, isOn) => {
    const next = { ...store.getState(), [id]: isOn };
    const raw = JSON.stringify(next);
    if (host.storage.setConfigurationItems)
      await host.storage.setConfigurationItems({ [storageKey]: raw });
    else {
      host.storage.setItem(storageKey, raw);
      await flushNativeConfiguration();
      const { error } = nativeConfigurationStatus.getState();
      if (error) throw new Error(error);
    }
    if (!disposed) store.setState(next, true);
  };

  ctx.provide("experiments", { store, change } satisfies ExperimentsService);
  ctx.effect(
    () =>
      workbench.register("settings", {
        id: "experiments",
        group: "basic",
        order: 90,
        label: "实验性功能",
        Icon: SparklesIcon,
        View: () => createElement(ExperimentsSettings, { store, change }),
      }),
    "experiments:settings",
  );
  ctx.effect(
    () => () => {
      disposed = true;
    },
    "experiments:resources",
  );
}
