import { useState } from "react";
import {
  type FileOp,
  type Step,
  toolLocation,
  toolStatus,
} from "../model/index.ts";
import { FileIcon } from "../../../shared/ui/icons.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { StatusLabel } from "./TraceStatus.tsx";
import { duration } from "./StepDetail.tsx";

export function TraceFiles({
  files,
  active,
  isChrys,
  choose,
  roundName,
}: {
  files: FileOp[];
  active?: ReadonlySet<string>;
  isChrys: boolean;
  choose: (step: Step, focus: string) => void;
  roundName?: (id: string) => string;
}) {
  const [limit, setLimit] = useState(100);
  const changes =
    isChrys &&
    new Set(
      files.filter((file) => file.confirmedChange).map((file) => file.path),
    ).size;
  return (
    <section className="space-y-1" aria-label="文件操作">
      <div className="flex items-baseline gap-2 px-2 pt-1">
        <h4 className="font-medium">文件操作</h4>
        {isChrys && files.length > 0 && (
          <span className="text-ui-caption text-ink-mute">
            已变更 {changes}
          </span>
        )}
      </div>
      {files.length === 0 && (
        <p className="px-2 text-ink-mute">暂无文件操作记录。</p>
      )}
      {files.slice(0, limit).map(({ tool, step, path, op }) => {
        const result = tool.result?.block;
        const detail = [
          op,
          roundName?.(step.round),
          result?.added == null
            ? undefined
            : "+" + result.added + " −" + result.removed,
          op === "读取" && result?.bytes != null
            ? (result.bytes / 1024).toFixed(1) + " KB"
            : undefined,
          tool.duration == null
            ? undefined
            : duration(tool.duration, tool.approx),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <NavigationRow
            key={JSON.stringify([step.id, path, toolLocation(tool)])}
            onClick={() => choose(step, toolLocation(tool))}
            className="border-b border-line"
          >
            <FileIcon
              aria-hidden
              className="ui-icon-14 shrink-0 text-ink-mute"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono" data-hint={path}>
                {path}
              </span>
              <span
                className="block text-ui-caption text-ink-mute"
                data-hint={tool.ref.row.timestamp}
              >
                {detail}
              </span>
            </span>
            <StatusLabel status={toolStatus(tool, active)} />
          </NavigationRow>
        );
      })}
      {limit < files.length && (
        <TextLink className="px-2 py-1" onClick={() => setLimit(limit + 100)}>
          显示更多操作
        </TextLink>
      )}
    </section>
  );
}
