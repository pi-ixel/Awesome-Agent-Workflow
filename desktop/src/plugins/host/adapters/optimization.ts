import type { OptimizationHost } from "../../../contracts/optimization/types.ts";
import type { NativeInvoke } from "./invoke.ts";

export function createOptimizationHost(invoke: NativeInvoke): OptimizationHost {
  const call = <T>(action: object) => invoke<T>("optimization_act", { action });
  return {
    models: (provider) => call({ type: "models", provider }),
    create: (input) => call({ type: "create", ...input }),
    fork: (id, from, purpose) => call({ type: "fork", id, from, purpose }),
    inspect: (id, path) => call({ type: "inspect", id, path }),
    artifacts: (id, path) => call({ type: "artifacts", id, path }),
    diff: (id, path) => call({ type: "diff", id, path }),
    configure: (input) => call({ type: "configure", ...input }),
    release: (id, configurationId) =>
      call({ type: "release", id, configurationId }),
    apply: (id, candidate) => call({ type: "apply", id, candidate }),
    restore: (id) => call({ type: "restore", id }),
    load: () => call({ type: "load" }),
    save: (id, value) => call({ type: "save", id, value }),
  };
}
