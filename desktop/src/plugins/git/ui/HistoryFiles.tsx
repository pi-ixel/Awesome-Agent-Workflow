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
import { GitImageDiff, GitReviewDiff } from "./GitReviewDiff.tsx";
import { reviewModel } from "../review/review.ts";
import type { FileStat } from "../review/historyPresentation.ts";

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
  file,
  path,
  back,
}: {
  query: ProjectGitQuery;
  hash: string;
  file?: FileStat;
  path: string;
  back: () => void;
}) {
  const surface = useRef<HTMLElement>(null);
  const [patch, show] = useState<string>();
  const [error, fail] = useState("");
  const [images, setImages] = useState<(string | null)[]>();
  const image = !!file?.binary && /\.(png|jpe?g|gif|webp)$/i.test(path);
  const status = file?.status;
  const binary = !!file?.binary;
  useEffect(() => {
    surface.current?.focus({ preventScroll: true });
    let active = true;
    async function load() {
      if (!query.inspect) throw new Error("当前仓库不支持历史文件预览");
      if (image) {
        const result = await Promise.all(
          [true, false].map(async (parent) => {
            if (parent ? status === "A" : status === "D") return null;
            return query.inspect!({
              kind: "fileImage",
              hash,
              path,
              parent,
            }).catch(() => "");
          }),
        );
        if (active) setImages(result);
      } else if (!binary) {
        const text = await query.inspect({ kind: "filePatch", hash, path });
        if (active) show(text);
      }
    }
    void load().catch((e) => {
      if (active) fail(describeUnknownError(e));
    });
    return () => {
      active = false;
    };
  }, [query, hash, path, image, status, binary]);
  const model = useMemo(() => {
    const data = reviewModel({ patch: patch ?? "", notice: null });
    let first = true;
    data.rows = data.rows.filter((row) => {
      if (row.kind !== "meta") return true;
      if (!row.text.startsWith("@@ ")) return false;
      if (first) {
        first = false;
        return false;
      }
      row.text = "···";
      return true;
    });
    return data;
  }, [patch]);
  return (
    <section
      ref={surface}
      tabIndex={-1}
      aria-label="提交文件差异"
      className="absolute inset-0 z-10 flex min-w-0 flex-col bg-base text-ui-sm outline-none"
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
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {image ? (
            images && <GitImageDiff before={images[0]} after={images[1]} />
          ) : binary ? (
            <p className="p-3 text-ink-mute">此二进制文件不支持预览</p>
          ) : model.rows.length ? (
            <GitReviewDiff responsive model={model} />
          ) : (
            patch !== undefined && (
              <p className="p-3 text-ink-mute">无文本差异</p>
            )
          )}
        </div>
      )}
    </section>
  );
}
