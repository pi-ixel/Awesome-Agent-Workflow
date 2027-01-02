import { useSyncExternalStore } from "react";
import { indexProgress, indexSummary } from "../../../shared/indexProgress.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { XIcon } from "../../../shared/ui/icons.tsx";
import { useWorkbenchEntries } from "./bindings/react.ts";

export function HeaderIndicators({
  compact = false,
}: {
  readonly compact?: boolean;
}) {
  const entries = useWorkbenchEntries("headerIndicators");
  const progress = useSyncExternalStore(indexProgress.subscribe, indexProgress.read);
  const data = progress?.data;
  const label = data?.phase === "indexing" && data.planned > 0 && data.analyzed <= data.planned
    ? "索引 " + Math.floor(data.analyzed * 100 / data.planned) + "%"
    : data?.phase === "scanning" ? "扫描中" : progress?.issue ? "索引异常" : "索引";
  return (
    <>
      {progress?.cancel && (
        <span className="flex items-center text-ui-sm text-ink-subtle">
          {!compact && <span className="hidden tabular-nums @min-[340px]/sidebar-header:inline">{label}</span>}
          <IconButton
            iconSize="compact"
            aria-label="取消后台索引"
            data-hint={indexSummary(progress) + "。点击取消后台索引"}
            onClick={progress.cancel}
            className="group flex shrink-0 items-center justify-center rounded-control text-ink-subtle enabled:hover:bg-hover enabled:hover:text-ink"
          >
            {!progress.issue && <Spinner className="ui-icon-14 group-hover:hidden group-focus-visible:hidden" />}
            <XIcon className={progress.issue ? "ui-icon-14" : "ui-icon-14 hidden group-hover:inline group-focus-visible:inline"} />
          </IconButton>
        </span>
      )}
      {entries.map(({ id, View }) => <View key={id} compact={compact} />)}
    </>
  );
}
