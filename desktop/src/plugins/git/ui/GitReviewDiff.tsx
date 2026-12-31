import { matchesRows, reviewGroups } from "../review/commitSelection.ts";
import { changeKey } from "../review/review.ts";
import type { LinePick } from "./GitWorkspace.tsx";
import { useNarrowPanel } from "./useNarrowPanel.ts";
import { DiffIssueAction } from "./DiffIssueAction.tsx";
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
  type DiffQuote,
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
  renderSelection,
  responsive = false,
  query = "",
  match,
  navigation = 0,
  onLocate,
  annotations,
  location,
  lineAction,
  onAddIssue,
}: {
  renderSelection?: (index:number,chunk:boolean)=>ReactNode;
  pick?: LinePick;
  responsive?: boolean;
  model: ReviewModel;
  query?: string;
  match?: ReviewMatch;
  navigation?: number;
  onLocate?: (element: HTMLElement) => void;
  annotations?: DiffAnnotationBinding<AnnotationDraftTarget>;
  location?: DiffLineRange;
  onAddIssue?: (quote: DiffQuote) => void;
  lineAction?: (side: "old" | "new", line: number) => ReactNode;
}) {
  const pickControls = useLineControls(model, pick);
  const controls = renderSelection ?? pickControls;
  const large = model.rows.length > 20000;
  const [hasWrap, setWrap] = useState(!large);
  const { ref, narrow } = useNarrowPanel(responsive ? 540 : 0);
  const virtual = large && !hasWrap;
  const viewport = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  // 隐藏的补丁头不能参与虚拟滚动高度计算。保留原始下标供选行和定位使用。
  const hiddenMeta = useMemo(() => {
    const first = model.rows.findIndex(row => row.kind !== "meta");
    return (i:number) => {
      const row = model.rows[i];
      return row?.kind === "meta" && (first < 0 || i < first ||
        (!row.text.startsWith("@@ ") && row.text !== "···"));
    };
  }, [model]);
  const pairs = useMemo(() => {
    if (!virtual) return [];

    const rows = model.rows,
      result: Array<[number | undefined, number | undefined]> = [];
    for (let i = 0; i < rows.length;) {
      if (hiddenMeta(i)) { i++; continue; }
      if (narrow || (rows[i]?.kind !== "del" && rows[i]?.kind !== "add")) {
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
  }, [model, virtual, narrow, hiddenMeta]);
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
  // 仅折叠整段共有的空格，保留源码文本、行内偏移和相对缩进。
  const indent = useMemo(()=>{
    if (!hasWrap || large || needle) return 0;
    let min=Infinity;
    for(const row of rows){
      if(row.kind==="meta")continue;
      const value=row.text.slice(1);
      const count=value.search(/[^ ]/);
      if(count<0)continue;
      min=Math.min(min,count);
      if(min<8)return 0;
    }
    return Number.isFinite(min)?min:0;
  },[rows,large,hasWrap,needle]);
  const edits = useMemo(() => {
    const ranges = new Map<number,[number, number]>();
    if (large || needle) return ranges;
    for(let n=0;n<rows.length;){
      if(rows[n]?.kind!=="del"){n++;continue}
      const start=n;
      while(rows[n]?.kind==="del")n++;
      const add=n;
      while(rows[n]?.kind==="add")n++;
      for(let k=0;k<Math.min(add-start,n-add);k++){
        const a=rows[start+k]!.text.slice(1),b=rows[add+k]!.text.slice(1);
        let l=0,r=0;
        const end=Math.min(a.length,b.length);
        while(l<end&&a[l]===b[l])l++;
        while(r<end-l&&a[a.length-1-r]===b[b.length-1-r])r++;
        if(l+r<2)continue;
        if(l+r<a.length)ranges.set(start+k,[l,a.length-r]);
        if(l+r<b.length)ranges.set(add+k,[l,b.length-r]);
      }
    }
    return ranges;
  }, [rows,large,needle]);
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
      const edit=present && index!==undefined ? edits.get(index) : undefined;
      if(indent && present && text.length>=indent){
        parts.push(<span key="indent" className="inline-block w-0 overflow-hidden align-bottom whitespace-pre">{text.slice(0,indent)}</span>);
        from=indent;
      }
      if(edit && item){
        parts.push(text.slice(from,edit[0]),<span key="edit" data-edit-range="" className={item.kind==="add"?"bg-ok-ink/20":"bg-danger-ink/20"}>{text.slice(edit[0],edit[1])}</span>);
        from=edit[1];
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
            className={`sticky ${controls ? (virtual ? "left-14" : "left-8") : "left-0"} z-[1] ${annotations || onAddIssue ? "w-[max(56px,8ch)]" : "w-[max(48px,6ch)]"} shrink-0 select-none border-r border-line px-2 text-right tabular-nums ${numberGutter}`}
            line={line || null}
            side={annotationSide}
            text={text}
            addLabel={onAddIssue ? "提 Issue" : undefined}
            onAdd={onAddIssue ?? annotation.add}
          />
          <code
            className={`block min-w-0 flex-1 px-3 ${hasWrap ? "whitespace-pre-wrap wrap-anywhere" : "whitespace-pre"}`}
            data-diff-annotation-location={isLocated || undefined}
          >
            <span
              {...((annotations || onAddIssue) &&
                diffLineProps(
                  side === "old" ? line : null,
                  side === "next" ? line : null,
                ))}
              className={isLocated ? "bg-find-highlight text-ink" : undefined}
            >
              {parts}
            </span>
          </code>
          {line !== null && lineAction?.(annotationSide, line)}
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
      if (!virtual && hiddenMeta(i)) continue;
      const meta = (
        <div
          key={i}
          style={virtual ? { height: 28, whiteSpace: "nowrap" } : undefined}
          className="min-w-0 wrap-anywhere px-3 text-ink-soft"
        >
          ···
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
      {onAddIssue && <DiffIssueAction root={ref} onAddIssue={onAddIssue} />}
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

export function GitImageDiff({before, after}: {before?: string | null; after?: string | null}) {
  const [zoom, setZoom] = useState(0);
  const [failed, setFailed] = useState(new Set<string>());
  const both = before != null && after != null;
  return <div className="text-ui-sm">
    <div className="flex h-9 items-center justify-end gap-1 border-b border-line px-2">
      {[0,1,2].map(scale => <ActionButton key={scale} tone={zoom===scale?"secondary":"ghost"} size="compact" aria-pressed={zoom===scale} onClick={()=>setZoom(scale)}>{scale?scale*100+"%":"适应窗口"}</ActionButton>)}
    </div>
    <div className={both?"grid grid-cols-2 divide-x divide-line":"grid"}>
      {[before,after].map((src,i)=>{
        if(src==null)return null;
        const label=i?"修改后":"修改前";
        return <figure key={label} className="min-w-0 p-3 text-center">
          <figcaption className="mb-3 text-ink-mute">{both?label:i?"新增图片":"删除图片"}</figcaption>
          <div className="flex min-h-56 max-h-96 overflow-auto rounded-control border border-line bg-surface-subtle">
            {/^data:image\/(png|gif|jpeg|webp);base64,/.test(src)&&!failed.has(src)?
              <div className={zoom?"m-auto shrink-0":"m-auto min-w-0"} style={{zoom:zoom||1}}><img alt={label} src={src} className={zoom?"max-w-none":"max-h-80 max-w-full object-contain"} onError={()=>setFailed(prev=>new Set(prev).add(src))}/></div>:
              <span className="m-auto text-ink-mute">图片不可用或超出预览限制</span>}
          </div>
        </figure>
      })}
    </div>
  </div>
}
