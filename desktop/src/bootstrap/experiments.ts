/**
 * 按实验性功能的开关装上或卸载插件：打开时装在根上，关闭时卸载。
 * 插件打开时才加载，没用到的不进首屏包。开关所在的插件重新装配时，跟着它的新开关重新来一遍。
 */
import type { Context, Fiber, Plugin } from "cordis";
import type {} from "../plugins/experiments/service.ts";
import type { ExperimentId } from "../plugins/experiments/service.ts";

export type ExperimentPluginLoader = () => Promise<Plugin>;

export function bindExperiments(
  root: Context,
  plugins: Readonly<Record<ExperimentId, ExperimentPluginLoader>>,
): Promise<void> {
  let ready!: () => void;
  const isReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  root.inject(["experiments"], (scoped) => {
    const ids = Object.keys(plugins) as ExperimentId[];
    const fibers = new Map<ExperimentId, Fiber>();
    const loading = new Set<ExperimentId>();
    let disposed = false;
    const isOn = (id: ExperimentId) =>
      !disposed && scoped.experiments.store.getState()[id];

    const follow = async (id: ExperimentId) => {
      const installed = fibers.get(id);
      if (!isOn(id)) {
        fibers.delete(id);
        void installed?.dispose();
        return;
      }
      if (installed || loading.has(id)) return;
      loading.add(id);
      let plugin: Plugin;
      try {
        plugin = await plugins[id]();
      } finally {
        loading.delete(id);
      }
      // 加载时开关可能来回变过，只看现在开没开。
      if (!isOn(id)) return;
      const fiber = root.plugin(plugin);
      fibers.set(id, fiber);
      await fiber;
    };
    const sync = () =>
      Promise.all(
        ids.map((id) =>
          // 一个没装上不影响别的；关掉再打开会重新加载。
          follow(id).catch((cause: unknown) =>
            console.error(`实验性功能 ${id} 没有打开`, cause),
          ),
        ),
      );
    scoped.effect(() => {
      void sync().then(() => ready());
      const stop = scoped.experiments.store.subscribe(() => {
        void sync();
      });
      return () => {
        disposed = true;
        stop();
        for (const fiber of fibers.values()) void fiber.dispose();
        fibers.clear();
      };
    }, "desktop:experiments");
  });
  return isReady;
}
