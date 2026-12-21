import { useEffect, useMemo, useRef, useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTreeIcon,
  FolderGlyph,
  TaskListIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  diffSurfaceClass,
  diffAppearance,
} from "../../../shared/ui/diffStyles.ts";
import type { FileStat } from "../review/historyPresentation.ts";
import { parsePatch } from "../diff/patch.ts";
import type { ProjectGitQuery } from "../types.ts";
import { GitFileStats } from "./GitFileStats.tsx";

export function HistoryFiles({
  files,
  grouped,
  toggle,
  close,
  open,
  active,
}: {
  files?: FileStat[];
  grouped: boolean;
  toggle: () => void;
  close: () => void;
  open: (path: string) => void;
  active?: string;
}) {
  const [limit, more] = useState(100);
  const [collapsed, fold] = useState(new Set<string>());
  const groups = useMemo(() => {
    const items = new Map<string, FileStat[]>();
    for (const file of files?.slice(0, limit) ?? []) {
      const dir = grouped
        ? file.path.substring(0, file.path.lastIndexOf("/"))
        : "";
      if (!items.has(dir)) items.set(dir, []);
      items.get(dir)!.push(file);
    }
    return [...items];
  }, [files, grouped, limit]);
  const label = grouped ? "平铺文件" : "按目录分组";
  return (
    <>
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line bg-surface-subtle px-2">
        <h4 className="font-semibold">变更文件</h4>
        <span className="mr-auto text-ink-mute tabular-nums">
          {files?.length}
        </span>
        <IconButton
          iconSize="compact"
          aria-label={label}
          data-hint={label}
          onClick={toggle}
        >
          {grouped ? (
            <TaskListIcon className="ui-icon-14" />
          ) : (
            <FileTreeIcon className="ui-icon-14" />
          )}
        </IconButton>
        <IconButton
          iconSize="compact"
          aria-label="关闭提交详情"
          data-hint="关闭提交详情"
          onClick={close}
        >
          <XIcon className="ui-icon-14" />
        </IconButton>
      </div>
      <div
        aria-label="提交变更文件"
        className="min-h-0 flex-1 overflow-auto p-1"
      >
        {files?.length === 0 && <p className="p-2 text-ink-mute">无文件变更</p>}
        {groups.map(([dir, items]) => (
          <div key={dir}>
            {dir && (
              <NavigationRow
                layout="tree"
                aria-expanded={!collapsed.has(dir)}
                data-hint={dir}
                onClick={() => {
                  const next = new Set(collapsed);
                  if (next.has(dir)) next.delete(dir);
                  else next.add(dir);
                  fold(next);
                }}
              >
                {collapsed.has(dir) ? (
                  <ChevronRightIcon className="ui-icon-12" />
                ) : (
                  <ChevronDownIcon className="ui-icon-12" />
                )}
                <FolderGlyph className="ui-icon-14 shrink-0" />
                <span className="truncate">{dir}</span>
              </NavigationRow>
            )}
            {!(grouped && collapsed.has(dir)) && (
              <div className={dir ? "pl-3" : ""}>
                <GitFileStats
                  files={items}
                  open={open}
                  active={active}
                  limit={limit}
                  more={() => more(limit + 100)}
                />
              </div>
            )}
          </div>
        ))}
        {files && limit < files.length && (
          <ActionButton
            size="compact"
            tone="ghost"
            onClick={() => more(limit + 100)}
          >
            显示更多文件
          </ActionButton>
        )}
      </div>
    </>
  );
}

// 按提交和文件挂载，保持历史列表的滚动位置，过期读取不能覆盖当前补丁。
export function HistoryPatch({
  query,
  hash,
  path,
  back,
}: {
  query: ProjectGitQuery;
  hash: string;
  path: string;
  back: () => void;
}) {
  const surface = useRef<HTMLElement>(null);
  const [patch, show] = useState<string>();
  const [error, fail] = useState("");
  const [limit, more] = useState(500);
  useEffect(() => {
    surface.current?.focus({ preventScroll: true });
    let active = true;
    void query.inspect?.({ kind: "filePatch", hash, path }).then(
      (text) => {
        if (active) show(text);
      },
      (e) => {
        if (active) fail(describeUnknownError(e));
      },
    );
    return () => {
      active = false;
    };
  }, [query, hash, path]);
  const rows = useMemo(() => (patch ? parsePatch(patch) : []), [patch]);
  return (
    <section
      ref={surface}
      tabIndex={-1}
      aria-label="提交文件差异"
      className="absolute inset-0 z-10 flex min-w-0 flex-col bg-base text-ui-sm"
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-surface-subtle px-2">
        <ActionButton
          tone="ghost"
          size="compact"
          leadingIcon={<ArrowLeftIcon className="ui-icon-14" />}
          onClick={back}
        >
          提交列表
        </ActionButton>
        <span className="min-w-0 flex-1 truncate" data-hint={path}>
          {path}
        </span>
        <code>{hash.slice(0, 7)}</code>
      </div>
      {error ? (
        <p role="alert" className="break-all p-2 text-danger-ink">
          {error}
        </p>
      ) : patch === "" ? (
        <p className="p-2">无文件差异</p>
      ) : (
        <div
          className={diffSurfaceClass + " min-h-0 flex-1 overflow-auto py-1"}
        >
          <div className="min-w-max">
            {rows.slice(0, limit).map((line, i) => (
              <div
                key={i}
                className={"flex gap-2 px-2 " + diffAppearance[line.kind].row}
              >
                <span className="w-10 text-right text-ink-mute select-none">
                  {line.old}
                </span>
                <span className="w-10 text-right text-ink-mute select-none">
                  {line.next}
                </span>
                <span className="whitespace-pre">{line.text}</span>
              </div>
            ))}
          </div>
          {rows.length > limit && (
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => more(limit + 500)}
            >
              继续显示
            </ActionButton>
          )}
        </div>
      )}
    </section>
  );
}
