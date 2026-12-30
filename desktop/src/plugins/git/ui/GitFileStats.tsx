import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { useState } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { diffAppearance } from "../../../shared/ui/diffStyles.ts";
import type { FileStat } from "../review/historyPresentation.ts";

export function GitFileStats({
  files,
  limit,
  more,
  open,
  active,
}: {
  open?: (path: string) => void;
  active?: string;
  files: FileStat[];
  limit: number;
  more: () => void;
}) {
  return (
    <>
      <ul>
        {files
          .slice(0, limit)
          .map(({ path, status, added, removed, binary }) => {
            const content = (
              <>
                <span
                  className={
                    "w-3 shrink-0 font-semibold " +
                    (status === "A"
                      ? diffAppearance.add.ink
                      : status === "D"
                        ? diffAppearance.del.ink
                        : "text-accent-ink")
                  }
                >
                  {status}
                </span>
                <span className="flex min-w-0 flex-1">
                  {!open && (
                    <span className="truncate text-ink-mute">
                      {path.slice(0, path.lastIndexOf("/") + 1)}
                    </span>
                  )}
                  <span className="max-w-full shrink-0 truncate">
                    {path.slice(path.lastIndexOf("/") + 1)}
                  </span>
                </span>
                {binary ? (
                  <span className="shrink-0 text-ink-mute">{open && /\.(webp|png|gif|jpe?g)$/i.test(path) ? "图片" : "二进制"}</span>
                ) : (
                  added !== undefined &&
                  removed !== undefined && (
                    <span className="flex shrink-0 gap-2 tabular-nums">
                      <span className={diffAppearance.add.ink}>+{added}</span>
                      <span className={diffAppearance.del.ink}>−{removed}</span>
                    </span>
                  )
                )}
              </>
            );
            return (
              <li
                key={path}
                data-hint={path}
                className="flex min-h-8 items-center gap-2 text-ui-sm"
              >
                {open ? (
                  <NavigationRow
                    aria-label={path}
                    aria-current={active === path}
                    onClick={() => open(path)}
                  >
                    {content}
                  </NavigationRow>
                ) : (
                  content
                )}
              </li>
            );
          })}
      </ul>
      {limit < files.length && (
        <ActionButton tone="ghost" size="compact" onClick={more}>
          显示更多文件
        </ActionButton>
      )}
    </>
  );
}

export function BranchComparison({ files }: { files: FileStat[] | undefined }) {
  const [limit, setLimit] = useState(100);
  if (!files)
    return (
      <p role="alert" className="text-danger-ink">
        比较结果不完整，请重新比较。
      </p>
    );
  if (!files.length)
    return (
      <p role="status" className="text-ink-mute">
        两个分支没有文件差异
      </p>
    );
  let added = 0,
    removed = 0;
  for (const file of files) {
    added += file.added ?? 0;
    removed += file.removed ?? 0;
  }
  return (
    <section aria-label="分支比较结果" className="min-h-0">
      <div className="flex items-center gap-2 border-b border-line pb-2 tabular-nums">
        <span className="flex-1 font-semibold">{files.length} 个文件</span>
        <span className={diffAppearance.add.ink}>+{added}</span>
        <span className={diffAppearance.del.ink}>−{removed}</span>
      </div>
      <div className="max-h-[45dvh] overflow-auto overscroll-contain pr-2">
        <GitFileStats
          files={files}
          limit={limit}
          more={() => setLimit((n) => n + 100)}
        />
      </div>
    </section>
  );
}
