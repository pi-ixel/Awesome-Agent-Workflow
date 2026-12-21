import type { GitChange } from "../../host/types.ts";
import { diffAppearance } from "../../../shared/ui/diffStyles.ts";

export function GitLineTotals({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  return (
    <span className="inline-flex shrink-0 gap-1.5 whitespace-nowrap tabular-nums">
      <span className={diffAppearance.add.ink}>+{added}</span>
      <span className={diffAppearance.del.ink}>−{removed}</span>
    </span>
  );
}

export function GitLineStats({ changes }: { changes: readonly GitChange[] }) {
  return changes.some((change) => change.statsUnavailable) ? (
    <span className="inline-flex shrink-0 gap-1.5 whitespace-nowrap tabular-nums">
      <span className="text-xs text-ink-subtle">统计暂不可用</span>
    </span>
  ) : (
    <GitLineTotals
      added={changes.reduce((total, change) => total + (change.added ?? 0), 0)}
      removed={changes.reduce(
        (total, change) => total + (change.removed ?? 0),
        0,
      )}
    />
  );
}
