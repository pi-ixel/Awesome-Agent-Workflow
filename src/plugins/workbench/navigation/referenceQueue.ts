import type { NavigationTarget } from "../types.ts";

type Result = NavigationTarget | null;
type Task = () => void;

export class ReferenceQueue {
  private readonly lanes = new Map<
    string,
    { active: number; pending: Task[] }
  >();

  run(
    key: string,
    limit: number,
    signal: AbortSignal,
    inspect: () => Promise<Result>,
  ): Promise<Result> {
    if (signal.aborted) return Promise.resolve(null);
    const lane = this.lanes.get(key) ?? { active: 0, pending: [] };
    this.lanes.set(key, lane);
    const drain = () => {
      while (lane.active < limit && lane.pending.length)
        lane.pending.shift()?.();
      if (!lane.active && !lane.pending.length) this.lanes.delete(key);
    };
    return new Promise((resolve) => {
      const start = () => {
        if (signal.aborted) {
          resolve(null);
          return;
        }
        lane.active++;
        void inspect()
          .then(
            (result) => resolve(signal.aborted ? null : result),
            () => resolve(null),
          )
          .finally(() => {
            lane.active--;
            drain();
          });
      };
      lane.pending.push(start);
      drain();
    });
  }
}
