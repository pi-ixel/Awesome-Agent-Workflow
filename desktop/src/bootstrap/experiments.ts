/**
 * 按实验性功能的开关装上或卸载插件：打开时装在根上，关闭时卸载。
 * 开关所在的插件重新装配时，跟着它的新开关重新来一遍。
 */
import type { Context, Fiber, Plugin } from "cordis";
import type {} from "../plugins/experiments/service.ts";
import type { ExperimentId } from "../plugins/experiments/service.ts";

export function bindExperiments(
  root: Context,
  plugins: Readonly<Record<ExperimentId, Plugin>>,
): Promise<void> {
  let ready!: () => void;
  const isReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  root.inject(["experiments"], (scoped) => {
    const fibers = new Map<ExperimentId, Fiber>();
    const sync = () => {
      const experiments = scoped.experiments.store.getState();
      const loading: PromiseLike<unknown>[] = [];
      for (const id of Object.keys(plugins) as ExperimentId[]) {
        const fiber = fibers.get(id);
        if (experiments[id] && !fiber) {
          const next = root.plugin(plugins[id]);
          fibers.set(id, next);
          loading.push(next);
        } else if (!experiments[id] && fiber) {
          fibers.delete(id);
          void fiber.dispose();
        }
      }
      return Promise.all(loading);
    };
    scoped.effect(() => {
      void sync().then(ready, ready);
      const stop = scoped.experiments.store.subscribe(() => void sync());
      return () => {
        stop();
        for (const fiber of fibers.values()) void fiber.dispose();
        fibers.clear();
      };
    }, "desktop:experiments");
  });
  return isReady;
}
