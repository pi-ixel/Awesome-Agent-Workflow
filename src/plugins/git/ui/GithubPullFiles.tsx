import { useId, useMemo, useRef, useState } from "react";
import type { DiffLineRange } from "../../../shared/annotations/types.ts";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { clampWidth } from "../../../shared/ui/controls/columnWidth.ts";
import type {
  GithubReviewWorkspace,
  IssueLocation,
} from "../review/githubReviewWorkspace.ts";
import { reviewFileTree, revealReviewPath } from "../review/fileTree.ts";
import { ReviewFileTree } from "./ReviewFileTree.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import {
  ChevronRightIcon,
  ChevronsDownIcon,
  LocateIcon,
  FileDiffIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  MessageCircleIcon,
} from "../../../shared/ui/icons.tsx";
import type { GithubPage, GithubPullFile } from "../review/codehubReview.ts";
import { reviewModel } from "../review/review.ts";
import { GitReviewDiff } from "./GitReviewDiff.tsx";
import { GitLineTotals } from "./GitLineStats.tsx";
import type { GithubNoteLocation } from "./GithubPullNotes.tsx";

export function GithubPullFiles({
  page,
  treeWidth,
  revealComment,
  draft,
  notes,
  onFocusNote,
  onAddIssue,
}: {
  page: GithubPage<GithubPullFile>;
  treeWidth?: GithubReviewWorkspace["treeWidth"];
  revealComment?: GithubNoteLocation;
  draft?: IssueLocation;
  notes: readonly GithubNoteLocation[];
  onFocusNote: (key: string) => void;
  onAddIssue?: (location: IssueLocation) => void;
}) {
  const revealPath =
    revealComment?.side === "LEFT"
      ? (page.items.find(
          (item) => item.previous_filename === revealComment.path,
        )?.filename ?? revealComment.path)
      : revealComment?.path;
  const [selectedPath, select] = useState(revealPath);
  const [query, setQuery] = useState("");
  const treeId = useId();
  const area = useRef<HTMLElement>(null);
  const pane = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(() => {
    const saved = treeWidth?.read();
    return saved ? clampWidth(saved, 160, 640) : null;
  });
  function commitWidth(value: number | null) {
    setWidth(value);
    treeWidth?.save(value);
  }
  const [isTreeOpen, setTreeOpen] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const needle = query.trim().toLowerCase();
  const [filteredCollapsed, setFilteredCollapsed] = useState<
    ReadonlySet<string>
  >(new Set());
  const closed = needle ? filteredCollapsed : collapsed;
  const changeClosed = needle ? setFilteredCollapsed : setCollapsed;
  const [revealId, setRevealId] = useState(0);
  const {
    root,
    ordered: visible,
    folders,
  } = useMemo(() => reviewFileTree(page.items, needle), [page.items, needle]);
  function toggleFolder(path: string) {
    const next = new Set(closed);
    if (!next.delete(path)) next.add(path);
    changeClosed(next);
  }
  function selectFile(path: string) {
    select(path);
    if (collapsed.size) setCollapsed(revealReviewPath(collapsed, path));
    if (needle) setFilteredCollapsed(revealReviewPath(filteredCollapsed, path));
    setRevealId((id) => id + 1);
  }
  const index = Math.max(
    0,
    visible.findIndex((item) => item.filename === selectedPath),
  );
  const file = visible[index];
  const patch = file?.patch;
  const model = useMemo(
    () => (patch ? reviewModel({ patch, notice: null }) : null),
    [patch],
  );
  const isDraftRange =
    draft != null &&
    draft.path ===
      (draft.side === "old"
        ? (file?.previous_filename ?? file?.filename)
        : file?.filename);
  const line = isDraftRange
    ? draft.line
    : file?.filename === revealPath
      ? revealComment?.line
      : undefined;
  const first = isDraftRange ? draft.startLine : revealComment?.startLine;
  const side = isDraftRange
    ? draft.side
    : revealComment?.side === "LEFT"
      ? "old"
      : "new";
  const location = useMemo<DiffLineRange | undefined>(
    () =>
      line == null
        ? undefined
        : {
            first: first ?? line,
            last: line,
            side,
          },
    [first, line, side],
  );
  const locations = useMemo(() => {
    const result = new Map<string, GithubNoteLocation>();
    for (const note of notes) {
      const key = note.side + ":" + note.line;
      if (
        (note.path === file?.filename ||
          (note.side === "LEFT" && note.path === file?.previous_filename)) &&
        (!result.has(key) || note.key === revealComment?.key)
      )
        result.set(key, note);
    }
    return result;
  }, [notes, file, revealComment?.key]);
  const isRevealUnavailable =
    selectedPath === revealPath &&
    revealComment &&
    !needle &&
    (file?.filename !== revealPath ||
      (location &&
        ![location.first, location.last].every((endpoint) =>
          model?.rows.some(
            (row) =>
              (location.side === "old" ? row.old : row.next) === endpoint,
          ),
        )));
  if (!page.items.length)
    return <EmptyState icon={<FileDiffIcon />} title="没有文件变更" />;

  return (
    <section
      ref={area}
      aria-label="文件差异"
      className="@container/files h-full min-h-0 min-w-0 bg-base"
    >
      <div className="flex h-full min-h-0 flex-col @[40rem]/files:flex-row">
        {isTreeOpen && (
          <>
            <nav
              ref={pane}
              style={
                {
                  "--review-tree-width": width ? width + "px" : undefined,
                } as React.CSSProperties
              }
              id={treeId}
              aria-label="变更文件"
              className="flex min-h-0 min-w-0 shrink-0 flex-col border-b border-line bg-surface max-h-[40%] @[40rem]/files:max-h-none @[40rem]/files:w-[var(--review-tree-width,clamp(12rem,26%,17rem))] @[40rem]/files:max-w-[calc(100%-321px)] @[40rem]/files:border-b-0"
            >
              <div className="flex shrink-0 items-center gap-1 pl-3 pr-1.5 pt-1.5 pb-1">
                <h3 className="flex-1 text-ui-sm font-semibold">
                  变更文件{" "}
                  <span className="font-normal text-ink-mute">
                    {visible.length}
                  </span>
                </h3>
                {file && (
                  <IconButton
                    iconSize="compact"
                    aria-label="定位当前文件"
                    data-hint="定位当前文件"
                    onClick={() => selectFile(file.filename)}
                  >
                    <LocateIcon className="ui-icon-16" />
                  </IconButton>
                )}
                {folders.size > 0 && (
                  <IconButton
                    iconSize="compact"
                    aria-label={closed.size ? "展开全部目录" : "收起全部目录"}
                    data-hint={closed.size ? "展开全部目录" : "收起全部目录"}
                    onClick={() =>
                      changeClosed(closed.size ? new Set() : folders)
                    }
                  >
                    <ChevronsDownIcon
                      className={
                        closed.size ? "ui-icon-14" : "ui-icon-14 rotate-180"
                      }
                    />
                  </IconButton>
                )}
              </div>
              <PageFilterSearch
                label="筛选变更文件"
                placeholder="按路径筛选"
                className="mx-2 mb-1 shrink-0"
                compact
                value={query}
                onChange={(value) => {
                  setQuery(value);
                  setFilteredCollapsed(new Set());
                }}
              />
              {file && (
                <ReviewFileTree
                  root={root}
                  activePath={file.filename}
                  collapsed={closed}
                  revealId={revealId}
                  onToggle={toggleFolder}
                  onSelect={selectFile}
                />
              )}
            </nav>
            <div className="hidden @[40rem]/files:block">
              <ColumnResizer
                label="调整变更文件栏宽度"
                hint="左右拖动调整宽度，双击恢复默认"
                placement="seam"
                growDirection="end"
                paneRef={pane}
                defaultWidthPx={220}
                minPx={160}
                maxPx={640}
                readWidth={() => pane.current?.offsetWidth ?? 220}
                readBounds={() => ({
                  min: 160,
                  max: Math.max(
                    160,
                    Math.min(640, (area.current?.clientWidth ?? 961) - 321),
                  ),
                })}
                onPreviewWidth={(next) =>
                  pane.current?.style.setProperty(
                    "--review-tree-width",
                    next + "px",
                  )
                }
                onCommitWidth={commitWidth}
                onReset={() => commitWidth(null)}
              />
            </div>
          </>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {page.hasMore && (
            <p className="px-3 py-1 text-ui-caption text-ink-mute">
              当前加载前 100 个文件，可在 CodeHub 查看全部。
            </p>
          )}
          {file ? (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                <IconButton
                  aria-label={isTreeOpen ? "收起文件树" : "展开文件树"}
                  data-hint={isTreeOpen ? "收起文件树" : "展开文件树"}
                  aria-controls={isTreeOpen ? treeId : undefined}
                  aria-expanded={isTreeOpen}
                  onClick={() => setTreeOpen(!isTreeOpen)}
                >
                  {isTreeOpen ? (
                    <PanelLeftCloseIcon className="ui-icon-16" />
                  ) : (
                    <PanelLeftOpenIcon className="ui-icon-16" />
                  )}
                </IconButton>
                <span
                  className="min-w-0 flex-1 truncate text-left text-ui-sm font-mono"
                  dir="rtl"
                  data-hint={file.filename}
                >
                  <bdi dir="ltr">
                    {file.previous_filename
                      ? file.previous_filename + " → "
                      : ""}
                    {file.filename}
                  </bdi>
                </span>
                <GitLineTotals
                  added={file.additions}
                  removed={file.deletions}
                />
                <IconButton
                  aria-label="上一文件"
                  data-hint="上一文件"
                  disabled={index === 0}
                  onClick={() => selectFile(visible[index - 1]!.filename)}
                >
                  <ChevronRightIcon className="ui-icon-16 rotate-180" />
                </IconButton>
                <IconButton
                  aria-label="下一文件"
                  data-hint="下一文件"
                  disabled={index + 1 >= visible.length}
                  onClick={() => selectFile(visible[index + 1]!.filename)}
                >
                  <ChevronRightIcon className="ui-icon-16" />
                </IconButton>
              </div>
              {isRevealUnavailable && (
                <p role="status" className="px-3 py-2 text-ui-sm text-warn-ink">
                  当前补丁未包含 Issue 对应的位置。
                </p>
              )}
              <div
                key={file.filename}
                className="min-h-0 flex-1 overflow-auto p-3"
              >
                {model ? (
                  <div className="overflow-hidden rounded-control border border-line">
                    <GitReviewDiff
                      model={model}
                      location={location}
                      onAddIssue={
                        onAddIssue
                          ? ({ side, first, last, quote }) =>
                              onAddIssue({
                                path:
                                  side === "old"
                                    ? (file.previous_filename ?? file.filename)
                                    : file.filename,
                                side,
                                startLine: first === last ? undefined : first,
                                line: last,
                                quote,
                              })
                          : undefined
                      }
                      lineAction={
                        locations.size
                          ? (side, number) => {
                              const note = locations.get(
                                (side === "old" ? "LEFT" : "RIGHT") +
                                  ":" +
                                  number,
                              );
                              return (
                                note && (
                                  <IconButton
                                    aria-label={
                                      "查看第 " +
                                      (note.startLine
                                        ? note.startLine + "–"
                                        : "") +
                                      number +
                                      " 行 Issue"
                                    }
                                    data-hint="查看 Issue"
                                    iconSize="compact"
                                    onClick={() => onFocusNote(note.key)}
                                  >
                                    <MessageCircleIcon className="ui-icon-14 text-brand" />
                                  </IconButton>
                                )
                              );
                            }
                          : undefined
                      }
                    />
                  </div>
                ) : (
                  <EmptyState
                    title="没有可显示的文本差异"
                    description={
                      file.notice ?? "CodeHub 未返回该文件的文本补丁。"
                    }
                  />
                )}
              </div>
            </>
          ) : (
            <EmptyState
              title="没有匹配的文件"
              description="试试文件名或路径的一部分。"
            />
          )}
        </div>
      </div>
    </section>
  );
}
