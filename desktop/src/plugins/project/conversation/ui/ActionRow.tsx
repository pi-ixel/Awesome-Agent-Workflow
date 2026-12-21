import { WorkIcon } from "./WorkIcon.tsx";
import { useContext } from "react";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ChevronRightIcon } from "../../../../shared/ui/icons.tsx";
import type { ToolCallItem } from "../types.ts";
import { action, leaf, FileLabels } from "./toolAction.ts";
import { toolIconKey } from "./workSummary.ts";
import { FilePathButton } from "../../ui/FilePathButton.tsx";

export function ActionRow({
  item,
  expanded,
  toggle,
  suppressMotion = false,
  streamingThought = false,
  shimmer = false,
}: {
  item: ToolCallItem | string;
  expanded: boolean;
  toggle: () => void;
  suppressMotion?: boolean;
  streamingThought?: boolean;
  shimmer?: boolean;
}) {
  const info = typeof item === "string" ? undefined : action(item);
  const title = typeof item === "string" ? item : action(item).title;
  const iconKey = typeof item === "string" ? "thought" : toolIconKey(item);

  const labels = useContext(FileLabels);
  const path = info?.path;
  const label = path ? (labels.get(path) ?? leaf(path)) : "";
  const arrow = (
    <ChevronRightIcon
      className={`ui-icon-16 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
    />
  );
  const main = (
    <NavigationRow
      layout="compound"
      type="button"
      aria-expanded={expanded}
      onClick={toggle}
      aria-label={[title, label, info?.failure, info?.range]
        .filter(Boolean)
        .join(" ")}
      className={`${path ? "" : "turn-process-row"} flex min-w-0 items-center gap-2 text-left text-ui-base ${path ? "flex-none! pr-2" : "w-full"}`}
    >
      <WorkIcon
        name={iconKey}
        active={
          !suppressMotion &&
          (typeof item === "string"
            ? streamingThought
            : (item.status === "in_progress" ||
                (item.status === "pending" && !!item.pendingActivity)) &&
              !item.cancelled &&
              (!item.subagent?.phase || item.subagent.phase === "running"))
        }
      />
      <span
        data-hint={title}
        className={`min-w-0 truncate ${shimmer ? "turn-status-shimmer" : ""}`}
      >
        {title}
      </span>
      {!path && arrow}
    </NavigationRow>
  );
  if (!path) return main;
  return (
    <div className="turn-process-row relative flex w-full min-w-0 items-center text-ui-base">
      {main}

      <FilePathButton path={path} line={info.line} label={label} />
      <NavigationRow
        layout="compound"
        type="button"
        aria-label={expanded ? "收起" : "展开"}
        aria-expanded={expanded}
        onClick={toggle}
        className="flex flex-auto! shrink-0! items-center gap-2 pl-2 text-ui-sm whitespace-nowrap"
      >
        {info.paths.length > 1 && <span>等 {info.paths.length} 个文件</span>}
        {info.failure}
        {info.range}
        {info.diff?.plus ? (
          <span className="action-plus">+{info.diff.plus}</span>
        ) : null}
        {info.diff?.minus ? (
          <span className="action-minus">−{info.diff.minus}</span>
        ) : null}
        {arrow}
      </NavigationRow>
    </div>
  );
}
