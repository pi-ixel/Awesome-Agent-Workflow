import { UiIcon } from "../../../shared/ui/UiIcon.tsx";
import { useSyncExternalStore } from "react";
import { indexProgress, indexSummary, type IndexCommand } from "../../../shared/indexProgress.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { TriangleAlertIcon } from "../../../shared/ui/icons.tsx";
import { useDocumentIndexSettings } from "../editor/workbenchBindings.ts";

export function IndexIndicator({ command }: { command?: IndexCommand }) {
  const open = useDocumentIndexSettings(command);
  const current = useSyncExternalStore(indexProgress.subscribe, indexProgress.read);
  const value = indexProgress.owns(command) ? current : undefined;
  const data = value?.data;
  const phase = data?.phase;
  const warning = !!value?.issue || phase === "partial" || phase === "failed";
  const visible = warning || value?.stopping || phase === "scanning" ||
    phase === "indexing" || phase === "invalidated";
  const ratio = !value?.stopping && phase === "indexing" && data &&
    data.planned > 0 && data.indexed >= 0 && data.indexed <= data.planned;
  return (
    <span className="inline-flex size-7 shrink-0 items-center justify-center">
      {visible && value && (
        <IconButton iconSize="compact" aria-label="管理当前项目索引"
          data-hint={indexSummary(value)}
          onClick={open}>
          {warning ? <TriangleAlertIcon className="ui-icon-16 text-warn-ink" /> :
            ratio && data ? (
              <UiIcon viewBox="0 0 20 20" className="ui-icon-16 text-accent-ink" fill="none">
                <circle cx="10" cy="10" r="8" pathLength={data.planned}
                  stroke="currentColor" strokeWidth="2" transform="rotate(-90 10 10)"
                  strokeDasharray={data.indexed + " " + data.planned} />
                <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="2" opacity=".25" />
              </UiIcon>
            ) : <Spinner className="ui-icon-16 motion-reduce:animate-none" />}
        </IconButton>
      )}
    </span>
  );
}
