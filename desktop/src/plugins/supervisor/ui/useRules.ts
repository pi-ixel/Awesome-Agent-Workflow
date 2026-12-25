import { useStore } from "zustand";
import { decisionRules, type Permission } from "../ledger/ledger.ts";
import { useRun, useSupervisor } from "./supervisorHooks.ts";

/** 写明的几类事，和把一类事放进哪一栏。同一类只留在一栏里。 */
export function useRules() {
  const { ledger } = useSupervisor();
  const run = useRun();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const { allowed, asks } = decisionRules(permissions);
  const has = (list: readonly Permission[], action: string) =>
    list.some((item) => item.action === action);
  const move = async (
    entry: Parameters<typeof ledger.allow>[0],
    from: readonly Permission[],
  ) => {
    // 先记新的再撤旧的，中间断了也不会两边都没有。
    await ledger.allow(entry);
    for (const item of from)
      if (item.action === entry.action) await ledger.revoke(item.id);
  };
  return {
    permissions,
    allowed,
    asks,
    isAsk: (action: string) => has(asks, action),
    isAllowed: (action: string) => has(allowed, action),
    /** 以后先问我。 */
    askFirst: (action: string, reason = "") =>
      run(
        move(
          { scope: "decision", isAsk: true, action, reason, project: null },
          allowed,
        ),
      ),
    /** 以后不用问我：替我定和亲自动手都算。 */
    letGo: (action: string, project: string | null = null) =>
      run(move({ isFree: true, action, project }, asks)),
    /** 以后这类取舍不用问我，只管替我定。 */
    letDecide: (action: string, reason: string) =>
      run(move({ scope: "decision", action, reason, project: null }, asks)),
  };
}
