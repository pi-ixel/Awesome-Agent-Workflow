import { useNarrowPanel } from "./useNarrowPanel.ts";
import { useState, type ReactNode } from "react";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { RefreshButton } from "../../../shared/ui/controls/RefreshButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import type { GitChange, GitSelection, GitSnapshot } from "../../host/types.ts";
import { changeKey } from "../review/review.ts";
import { GitLineStats } from "./GitLineStats.tsx";

export type WorkspaceView = {
  refresh: () => Promise<void>;
  render: (change: GitChange) => ReactNode;
  untracked: boolean;
};

export function GitWorkspace({
  focused: active,
  focusFile: pick,
  expanded,
  zoom,
  view,
  data,
  selected,
  update,
  composer,
  preview,
  back,
  pending,
}: {
  focused?: string;
  focusFile: (file?: string) => void;
  expanded: boolean;
  zoom: () => void;
  view: WorkspaceView;
  data: GitSnapshot;
  selected: GitSelection[];
  update: (files: GitSelection[]) => void;
  composer: ReactNode;
  preview?: ReactNode;
  back: () => void;
  pending: boolean;
}) {
  const { ref, narrow } = useNarrowPanel(600);
  const [drawer, toggle] = useState(false);
  const hasPreview = !!preview;
  const [previous, setPrevious] = useState(hasPreview);
  if (previous !== hasPreview) {
    setPrevious(hasPreview);
    if (hasPreview) toggle(false);
  }
  const [limit, more] = useState(100);
  const files = data.changes.filter((c) => c.source !== "branch");
  const current =
    files.find((c) => changeKey(c) === active) ??
    files.find((c) => (c.source === "untracked") === view.untracked) ??
    files[0];
  const keys = new Set(selected.map((f) => JSON.stringify([f.path, f.staged])));
  const title = "变更文件 · " + selected.length + " / " + files.length;
  return (
    <div
      ref={ref}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden text-ui-sm"
    >
      {(!narrow || drawer) && (
        <aside
          aria-label="变更与提交"
          className={
            narrow
              ? "absolute inset-0 z-20 flex flex-col bg-base"
              : "flex w-[38%] min-w-[236px] max-w-[320px] flex-col border-r border-line bg-base"
          }
        >
          <div className="flex items-center justify-between gap-1 border-b border-line px-3 py-1.5">
            <b className="truncate">{title}</b>
            {files.length > 0 &&
              !files.some(
                (c) =>
                  c.added === undefined ||
                  c.removed === undefined ||
                  c.statsUnavailable,
              ) && <GitLineStats changes={files} />}
            {!expanded && !narrow && (
              <ActionButton size="compact" tone="ghost" onClick={zoom}>
                放大
              </ActionButton>
            )}
            {narrow ? (
              <ActionButton
                size="compact"
                tone="ghost"
                onClick={() => toggle(false)}
              >
                返回差异
              </ActionButton>
            ) : (
              <RefreshButton onRefresh={view.refresh} />
            )}
          </div>
          <div className="min-h-20 flex-1 overflow-auto p-1.5">
            {files.slice(0, limit).map((c) => {
              const staged = c.source === "staged";
              const checked = keys.has(JSON.stringify([c.path, staged]));
              const name = c.path.split("/").at(-1);
              const folder = c.path.slice(0, c.path.lastIndexOf("/") + 1);
              const status = staged
                ? "已暂存"
                : c.source === "untracked"
                  ? "未跟踪"
                  : c.source === "conflict"
                    ? "冲突"
                    : c.status;
              return (
                <div
                  className={
                    "flex items-center gap-1.5 rounded-control px-2 py-1 " +
                    (current === c && !preview
                      ? "bg-surface-hover"
                      : "hover:bg-hover")
                  }
                  key={changeKey(c)}
                >
                  {c.oldPath || c.source === "conflict" ? (
                    <span className="text-warn-ink">!</span>
                  ) : (
                    <Checkbox
                      checked={checked}
                      disabled={pending}
                      label={
                        <span className="sr-only">
                          {status} · {c.path}
                        </span>
                      }
                      onChange={(v) =>
                        update(
                          v
                            ? [...selected, { path: c.path, staged }]
                            : selected.filter(
                                (f) => f.path !== c.path || f.staged !== staged,
                              ),
                        )
                      }
                    />
                  )}
                  <NavigationRow
                    layout="compound"
                    aria-current={
                      current === c && !preview ? "true" : undefined
                    }
                    data-hint={c.path}
                    aria-label={"查看 " + status + " " + c.path}
                    className="min-w-0 flex-1 gap-1"
                    onClick={() => {
                      pick(changeKey(c));
                      toggle(false);
                      back();
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{name}</span>
                      <span className="block truncate text-ui-caption text-ink-mute">
                        {status} {folder}
                      </span>
                    </span>
                    <GitLineStats changes={[c]} />
                  </NavigationRow>
                </div>
              );
            })}
            {!files.length && (
              <p className="p-3 text-ink-mute">工作区没有变更</p>
            )}
            {files.length > limit && (
              <NavigationRow onClick={() => more(limit + 100)}>
                显示更多文件
              </NavigationRow>
            )}
          </div>
          <div className="max-h-[60%] space-y-2 overflow-auto border-t border-line p-3">
            {composer}
          </div>
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {narrow && (
          <div className="flex items-center gap-2 border-b border-line px-2 py-1">
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => toggle(true)}
            >
              文件与提交 · {selected.length}/{files.length}
            </ActionButton>
            <ActionButton size="compact" tone="ghost" onClick={zoom}>
              放大
            </ActionButton>
            <RefreshButton onRefresh={view.refresh} />
          </div>
        )}
        {preview ? (
          <>
            <div className="flex items-center justify-between border-b border-line px-3 py-1">
              <b>提交预览 · {selected.length} 个文件</b>
              <ActionButton size="compact" tone="ghost" onClick={back}>
                返回文件
              </ActionButton>
            </div>
            {preview}
          </>
        ) : current ? (
          view.render(current)
        ) : (
          <p className="m-auto text-ink-mute">暂无差异</p>
        )}
      </div>
    </div>
  );
}
