import { matchesRows, reviewGroups } from "../review/commitSelection.ts";
import { changeKey } from "../review/review.ts";
import type { LinePick } from "./GitWorkspace.tsx";
import { useNarrowPanel } from "./useNarrowPanel.ts";
import {
  useMemo,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ReviewMatch, ReviewModel } from "../review/review.ts";
import { Checkbox, ActionButton } from "../../../shared/ui/controls.tsx";
import { WrapTextIcon } from "../../../shared/ui/icons.tsx";
import type { DiffLineRange } from "../../../shared/annotations/types.ts";
import type { AnnotationDraftTarget } from "../../project/types.ts";
import {
  diffLineProps,
  includesDiffLine,
} from "../../../shared/annotations/diffSelection.ts";
import {
  DiffAnnotationActions,
  DiffLineNumber,
  useDiffAnnotation,
  type DiffAnnotationBinding,
} from "../../../shared/ui/DiffAnnotations.tsx";
import {
  diffAppearance,
  diffSurfaceClass,
} from "../../../shared/ui/diffStyles.ts";

export function GitReviewDiff({
  model,
  pick,
  responsive = false,
  query = "",
  match,
  navigation = 0,
  onLocate,
  annotations,
  location,
}: {
  pick?: LinePick;
  responsive?: boolean;
  model: ReviewModel;
  query?: string;
  match?: ReviewMatch;
  navigation?: number;
  onLocate?: (element: HTMLElement) => void;
  annotations?: DiffAnnotationBinding<AnnotationDraftTarget>;
  location?: DiffLineRange;
}) {
  const controls = useLineControls(model, pick);
  const large = model.rows.length > 20000;
  const [hasWrap, setWrap] = useState(!large);
  const { ref, narrow } = useNarrowPanel(responsive ? 540 : 0);
  const virtual = large && !hasWrap;
  const viewport = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const pairs = useMemo(() => {
    if (!virtual) return [];
    if (narrow) return model.rows.map((_, i): [number, number] => [i, i]);
    const rows = model.rows,
      result: Array<[number | undefined, number | undefined]> = [];
    for (let i = 0; i < rows.length;) {
      if (rows[i]?.kind !== "del" && rows[i]?.kind !== "add") {
        result.push([i, i]);
        i++;
        continue;
      }
      const start = i;
      while (rows[i]?.kind === "del") i++;
      const next = i;
      while (rows[i]?.kind === "add") i++;
      for (let n = 0; n < Math.max(next - start, i - next); n++)
        result.push([
          start + n < next ? start + n : undefined,
          next + n < i ? next + n : undefined,
        ]);
    }
    return result;
  }, [model, virtual, narrow]);
  const targetIndex = useMemo(
    () =>
      pairs.findIndex((pair) =>
        pair.some(
          (i) =>
            i !== undefined &&
            (match
              ? i === match.row
              : location &&
                includesDiffLine(
                  location,
                  location.side,
                  location.side === "old"
                    ? (model.rows[i]?.old ?? null)
                    : (model.rows[i]?.next ?? null),
                )),
        ),
      ),
    [pairs, location, match, model],
  );
  useLayoutEffect(() => {
    if (!virtual || !viewport.current) return;
    const next = Math.max(0, targetIndex - 8);
    viewport.current.scrollTop = next * 28;
    setTop(next);
  }, [virtual, targetIndex, navigation, model]);
  const fromRow = Math.max(0, top - 12),
    toRow = Math.min(pairs.length, top + 60);

  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const pages = useMemo(() => {
    const result = [0],
      encoder = new TextEncoder();
    let bytes = 0;
    if (!virtual)
      model.rows.forEach((row, i) => {
        const size = model.chunked ? encoder.encode(row.text).length + 1 : 0;
        if (
          i > result[result.length - 1]! &&
          (i - result[result.length - 1]! >= 1000 || bytes + size > 2097152)
        ) {
          result.push(i);
          bytes = 0;
        }
        bytes += size;
      });
    return result;
  }, [model, virtual]);
  const [page, setPage] = useState(() => {
    if (!location) return 0;
    const row = model.rows.findIndex((row) =>
      includesDiffLine(
        location,
        location.side,
        location.side === "old" ? row.old : row.next,
      ),
    );
    return Math.max(0, row);
  });

  const annotation = useDiffAnnotation(ref, annotations);
  const sides = useRef<(HTMLDivElement | null)[]>([null, null]);
  const contents = useRef<(HTMLDivElement | null)[]>([null, null]);
  const appliedOffsets = useRef([0, 0]);
  useEffect(() => {
    const container = ref.current;
    if (!container || hasWrap || narrow) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const [left, right] = contents.current;
        if (!left || !right) return;
        const offset = Math.max(
          sides.current[0]?.scrollLeft ?? 0,
          sides.current[1]?.scrollLeft ?? 0,
        );
        left.style.minWidth = "100%";
        right.style.minWidth = "100%";
        const [leftViewport, rightViewport] = sides.current;
        if (!leftViewport || !rightViewport) return;
        const range = Math.max(
          0,
          left.scrollWidth - leftViewport.clientWidth,
          right.scrollWidth - rightViewport.clientWidth,
        );
        left.style.minWidth = `${leftViewport.clientWidth + range}px`;
        right.style.minWidth = `${rightViewport.clientWidth + range}px`;
        for (const [index, side] of sides.current.entries()) {
          if (!side) continue;
          side.scrollLeft = offset;
          appliedOffsets.current[index] = side.scrollLeft;
        }
      });
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(container);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [model, query, match, navigation, page, expanded, hasWrap, narrow, ref]);
  const synchronize = (side: number) => {
    const source = sides.current[side];
    const opposite = 1 - side;
    const target = sides.current[opposite];
    // 同步另一栏也会排队触发滚动事件，旧事件不能覆盖下一次滚动。
    if (
      !source ||
      !target ||
      Math.abs(source.scrollLeft - (appliedOffsets.current[side] ?? 0)) <= 0.5
    )
      return;
    appliedOffsets.current[side] = source.scrollLeft;
    target.scrollLeft = source.scrollLeft;
    appliedOffsets.current[opposite] = target.scrollLeft;
  };
  const needle = query.trim().toLocaleLowerCase();
  let pageNumber = pages.length - 1;
  while (pageNumber > 0 && pages[pageNumber]! > (match?.row ?? page))
    pageNumber--;
  const pageStart = pages[pageNumber] ?? 0;
  const pageEnd = pages[pageNumber + 1] ?? model.rows.length;
  useEffect(() => {
    const target = match
      ? ref.current?.querySelector<HTMLElement>('[data-current-hit="true"]')
      : null;
    if (target) {
      if (onLocate) onLocate(target);
      else target.scrollIntoView?.({ block: "center", inline: "nearest" });
    }
  }, [match, navigation, pageStart, onLocate, hasWrap, ref, narrow]);
  useEffect(() => {
    if (!location) return;
    ref.current
      ?.querySelector('[data-diff-annotation-location="true"]')
      ?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [location, ref, narrow]);
  const rows = model.rows;
  const displayed: [ReactNode[], ReactNode[]] = [[], []];
  const pushPair = (old: ReactNode, next: ReactNode) => {
    displayed[0].push(old);
    displayed[1].push(next);
  };
  const spacer = (key: string, count: number) => (
    <div key={key} style={{ height: count * 28 }} />
  );
  if (virtual) pushPair(spacer("top", fromRow), spacer("top", fromRow));
  for (
    let i = virtual ? fromRow : pageStart;
    i < (virtual ? toRow : pageEnd);
    i++
  ) {
    const pair = virtual ? pairs[i] : undefined;
    const row = rows[pair?.[0] ?? pair?.[1] ?? i];
    if (!row) continue;
    if (!virtual && row.hidden && !needle && !location && !expanded.has(i)) {
      const start = i;
      while (i + 1 < pageEnd && rows[i + 1]?.hidden && !expanded.has(i + 1))
        i++;
      const end = i;
      const contextButton = (
        <ActionButton
          tone="ghost"
          key={`context-${start}`}
          align="start"
          className="w-full px-3 py-1 text-ink-mute transition-colors hover:bg-hover"
          onClick={() =>
            setExpanded((old) => {
              const next = new Set(old);
              for (let n = start; n <= end; n++) next.add(n);
              return next;
            })
          }
        >
          展开 {end - start + 1} 行未修改内容
        </ActionButton>
      );
      pushPair(contextButton, contextButton);
      continue;
    }
    const startIndex = pair?.[0] ?? pair?.[1] ?? i;
    const chunk = controls?.(startIndex, true);
    if (chunk && !virtual) {
      const head = (
        <div
          key={"block-" + i}
          className="flex items-center gap-2 bg-surface-hover px-2 text-ui-sm text-ink-mute"
        >
          {chunk}
          <span>变更块 · 第 {row.old ?? row.next} 行</span>
        </div>
      );
      pushPair(
        head,
        <div
          key={"block-" + i}
          className="bg-surface-hover text-transparent"
          aria-hidden="true"
        >
          ·
        </div>,
      );
    }
    const cell = (index: number | undefined, side: "old" | "next") => {
      const item = index === undefined ? undefined : rows[index];
      const present =
        item && (side === "old" ? item.old !== null : item.next !== null);
      const text = present ? item.text.slice(1) : " ";
      const line = present ? (side === "old" ? item.old : item.next) : null;
      const annotationSide = side === "old" ? "old" : "new";
      const isLocated = includesDiffLine(location, annotationSide, line);
      const appearance = diffAppearance[present ? item.kind : "missing"];
      // 增删标记只画在最左侧的固定列，避免勾选列和行号列各画一条。
      const numberGutter =
        controls && present && (item.kind === "add" || item.kind === "del")
          ? appearance.gutter
          : appearance.stickyGutter;
      const parts = [];
      let from = 0;
      if (needle && present) {
        const lower = text.toLocaleLowerCase();
        for (
          let start = lower.indexOf(needle);
          start !== -1;
          start = lower.indexOf(needle, start + needle.length)
        ) {
          parts.push(text.slice(from, start));
          const current =
            match !== undefined &&
            match.row === index &&
            match.start === start &&
            (match.side === side || match.side === "patch");
          parts.push(
            <mark
              key={start}
              data-current-hit={current || undefined}
              className={
                current
                  ? "bg-find-highlight-active text-find-highlight-active-ink"
                  : "bg-find-highlight text-ink"
              }
            >
              {text.slice(start, start + needle.length)}
            </mark>,
          );
          from = start + needle.length;
        }
      }
      parts.push(text.slice(from));
      return (
        <div
          key={`row-${narrow ? index : displayed[side === "old" ? 0 : 1].length}`}
          style={virtual ? { height: 28 } : undefined}
          className={`group/line flex min-w-0 ${appearance.row}`}
        >
          {controls && (
            <span
              className={
                "sticky left-0 z-[2] flex w-8 shrink-0 items-center justify-center " +
                appearance.stickyGutter
              }
            >
              {present && index !== undefined && controls(index, false)}
            </span>
          )}
          {controls && virtual && (
            <span
              className={
                "sticky left-8 z-[2] flex w-6 shrink-0 items-center " +
                numberGutter
              }
            >
              {index === startIndex && chunk}
            </span>
          )}
          <DiffLineNumber
            className={`sticky ${controls ? (virtual ? "left-14" : "left-8") : "left-0"} z-[1] ${annotations ? "w-[max(56px,8ch)]" : "w-[max(48px,6ch)]"} shrink-0 select-none border-r border-line px-2 text-right tabular-nums ${numberGutter}`}
            line={line}
            side={annotationSide}
            text={text}
            onAdd={annotation.add}
          />
          <code
            className={`block min-w-0 flex-1 px-3 ${hasWrap ? "whitespace-pre-wrap wrap-anywhere" : "whitespace-pre"}`}
            data-diff-annotation-location={isLocated || undefined}
          >
            <span
              {...(annotations &&
                diffLineProps(
                  side === "old" ? line : null,
                  side === "next" ? line : null,
                ))}
              className={isLocated ? "bg-find-highlight text-ink" : undefined}
            >
              {parts}
            </span>
          </code>
        </div>
      );
    };
    // 相邻删除/新增块逐行配对，较短的一侧留空；查找仍保留原始行索引。
    if (narrow && row.kind !== "meta")
      displayed[0].push(cell(i, row.kind === "del" ? "old" : "next"));
    else if (pair && row.kind !== "meta") {
      pushPair(cell(pair[0], "old"), cell(pair[1], "next"));
    } else if (row.kind === "del" || row.kind === "add") {
      const old: number[] = [],
        next: number[] = [];
      while (i < pageEnd && rows[i]?.kind === "del") old.push(i++);
      while (i < pageEnd && rows[i]?.kind === "add") next.push(i++);
      i--;
      for (let n = 0; n < Math.max(old.length, next.length); n++) {
        pushPair(cell(old[n], "old"), cell(next[n], "next"));
      }
    } else if (row.kind === "meta") {
      const meta = (
        <div
          key={i}
          style={virtual ? { height: 28, whiteSpace: "nowrap" } : undefined}
          className="min-w-0 wrap-anywhere px-3 text-ink-soft"
        >
          {row.text}
        </div>
      );
      pushPair(meta, meta);
    } else {
      pushPair(cell(i, "old"), cell(i, "next"));
    }
  }
  if (virtual)
    pushPair(
      spacer("end", pairs.length - toRow),
      spacer("end", pairs.length - toRow),
    );
  return (
    /* bg-base：ZCode lightweight-diff-preview 根容器 bg-background（desktop
       等价 token）——增删 14% mix 行与 context 行合成在内容底上，不随右栏
       surface 提亮 */
    <div
      ref={ref}
      {...annotation.handlers}
      aria-label={narrow ? "Git 统一差异" : "Git 左右差异"}
      className={`overflow-x-auto text-ui-sm ${diffSurfaceClass}`}
    >
      <div className="flex justify-end border-b border-line px-2 py-1">
        {(large || model.chunked) && (
          <span className="mr-auto text-ink-soft">大差异已分块显示</span>
        )}
        <ActionButton
          tone="ghost"
          size="compact"
          aria-pressed={hasWrap}
          className={hasWrap ? "bg-raised text-ink" : ""}
          leadingIcon={<WrapTextIcon className="ui-icon-14" />}
          onClick={() => setWrap(!hasWrap)}
        >
          换行
        </ActionButton>
      </div>
      {!virtual && pageStart > 0 && !match && (
        <ActionButton
          tone="ghost"
          type="submit"
          className="p-2"
          onClick={() => setPage(pages[pageNumber - 1] ?? 0)}
        >
          上一段
        </ActionButton>
      )}
      <div
        ref={viewport}
        onScroll={
          virtual
            ? (e) => setTop(Math.floor(e.currentTarget.scrollTop / 28))
            : undefined
        }
        className={virtual ? "max-h-[65vh] overflow-y-auto" : undefined}
      >
        <div
          className={
            narrow
              ? "grid grid-cols-1"
              : "grid grid-cols-2 divide-x divide-line"
          }
        >
          {displayed.slice(0, narrow ? 1 : 2).map((column, side) => (
            <div
              key={side}
              aria-label={
                narrow ? "统一差异" : side === 0 ? "修改前" : "修改后"
              }
              data-annotation-column
              ref={(element) => {
                sides.current[side] = element;
              }}
              onScroll={hasWrap ? undefined : () => synchronize(side)}
              className={
                hasWrap
                  ? "grid min-w-0 grid-rows-subgrid"
                  : "min-w-0 overflow-x-auto"
              }
              style={
                hasWrap
                  ? {
                      gridColumn: side + 1,
                      gridRow: `1 / span ${Math.max(1, column.length)}`,
                    }
                  : undefined
              }
            >
              <div
                ref={(element) => {
                  contents.current[side] = element;
                }}
                className={hasWrap ? "contents" : "w-max min-w-full"}
              >
                {column}
              </div>
            </div>
          ))}
        </div>
      </div>
      {!virtual && pageEnd < rows.length && !match && (
        <ActionButton
          tone="ghost"
          type="submit"
          className="p-2"
          onClick={() => setPage(pageEnd)}
        >
          下一段（共 {rows.length} 行）
        </ActionButton>
      )}
      <DiffAnnotationActions state={annotation} />
    </div>
  );
}

function useLineControls(model: ReviewModel, pick?: LinePick) {
  const patch = pick?.patch;
  const groups = useMemo(
    () => (patch ? reviewGroups(model, patch) : undefined),
    [patch, model],
  );
  if (!groups || !pick) return;
  const {
    file,
    selection: { picks, update, pending },
  } = pick;
  const key = changeKey(file),
    partial = picks.get(key);
  const valid = !partial || matchesRows(partial.rows, groups.rows);
  const has = (n: number) =>
    partial === null || !!(valid && partial?.included.has(n));
  return (index: number, chunk: boolean) => {
    const row = model.rows[index];
    const k = row && groups.index.get(row);
    if (!row || k === undefined) return;
    const ids = chunk ? groups.starts.get(k) : [k];
    if (!ids) return;
    const all = ids.every(has);
    const mixed = !all && ids.some(has);
    const label = chunk
      ? "选择变更块 " + (row.old ?? row.next)
      : (row.kind === "add" ? "选择新增行 " : "选择删除行 ") +
        (row.next ?? row.old);
    return (
      <Checkbox
        className={
          "inline-flex items-center " +
          (!chunk && !all
            ? "opacity-0 group-hover/line:opacity-100 focus-within:opacity-100"
            : "")
        }
        label={null}
        appearance="tree"
        accessibleName={label}
        checked={all}
        mixed={mixed}
        disabled={pending || pick.stale}
        onChange={(on) => {
          const included =
            partial === null
              ? new Set(groups.index.values())
              : new Set(valid ? partial?.included : undefined);
          ids.forEach((id) => (on ? included.add(id) : included.delete(id)));
          const next = new Map(picks);
          if (!included.size) next.delete(key);
          else
            next.set(
              key,
              included.size === groups.rows.length
                ? null
                : { included, rows: groups.rows },
            );
          update(next);
        }}
      />
    );
  };
}
