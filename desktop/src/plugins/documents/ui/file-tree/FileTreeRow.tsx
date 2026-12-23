import { absorbFile, fileDropCandidates, fileDropTarget } from "./fileDragFusion.ts";
import { useHintImage, type ReadHintImage } from "../../../../shared/ui/controls/hintImage.ts";
import { createPortal } from "react-dom";
import { treeRowEnterClass } from "../../../../shared/ui/TreeMotion.tsx";
import { keyboardFocusClass, rowSelectedClass } from "../../../../shared/ui/controls.tsx";
/**
 * 文件树单行渲染（对齐 ZCode WorkspaceFileTreeRowView.tsx:210-333；token
 * 换算：foreground→ink、subtlest→ink-subtlest，text-ui-base 两边同名同源
 * --ui-font-size，不换算）：
 *
 * - 行高 28px，选中底色和键盘焦点复用共享变量；
 * - 左缩进 = depth*12px + 8px（CSS 变量驱动），depth>0 画层级引导线；
 * - 文件夹图标表示目录的开合状态；
 * - Git：行名全色、行尾字母 /70（无定宽列）、目录圆点 /60（loading 时隐藏圆点）；
 * - deleted 虚拟行不可拖拽、点击/Enter 只选中不打开。
 */
import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { AlertCircleIcon } from "../../../../shared/ui/file-icons/icons.tsx";
import { Spinner } from "../../../../shared/ui/controls.tsx";
import { FileEntryLabel } from "../../../../shared/ui/file-icons/FileEntryLabel.tsx";
import { WORKSPACE_FILE_MIME } from "../../../../shared/workspaceFileReference.ts";
import { getHierarchyGuideStyle } from "./hierarchyGuides.ts";
import { buildFileMentionMarkdown } from "./helpers.ts";
import {
  getGitStatusDotClass,
  getGitStatusIndicator,
  getGitStatusIndicatorClass,
  getGitStatusTextClass,
  GIT_STATUS_LABELS,
} from "./statusStyles.ts";
import type { FileTreeGitStatus, FileTreeRow } from "./model.ts";

export interface FileTreeRowHandlers {
  readonly usesPointerDrag?: boolean;
  readonly preview?: ReadHintImage;
  onSelect: (row: FileTreeRow) => void;
  onCopy?: (row: FileTreeRow) => void;
  onToggleDirectory: (row: FileTreeRow) => void;
  onOpenFile: (row: FileTreeRow, anchor: HTMLElement) => void;
  onOpenContextMenu: (row: FileTreeRow, x: number, y: number, anchor: HTMLElement) => void;
}

export function FileTreeRow({
  layout = "absolute",
  animateEnter = false,
  row,
  style,
  selected,
  gitStatus,
  directoryGitStatuses,
  root,
  relativePath,
  handlers,
}: {
  readonly layout?: "absolute" | "static";
  readonly animateEnter?: boolean;
  readonly row: FileTreeRow;
  /** 绝对布局传虚拟定位（height+translateY）；吸顶等静态布局传 {}。 */
  readonly style?: CSSProperties;
  readonly selected: boolean;
  readonly gitStatus: FileTreeGitStatus | null;
  readonly directoryGitStatuses: readonly FileTreeGitStatus[];
  readonly root: string;
  readonly relativePath: string;
  readonly handlers: FileTreeRowHandlers;
}) {
  const [dragging, setDragging] = useState(false);
  const isDirectory = row.type === "directory";
  const isDeleted = !isDirectory && gitStatus === "deleted";
  const hintImageRef = useHintImage(!isDirectory && !isDeleted ? row.path : undefined, handlers.preview);
  const pointerDrag = useRef<{
    id: number;
    x: number;
    y: number;
    target: HTMLElement | null;
    transfer: DataTransfer | null;
    candidates?: NodeListOf<HTMLElement>;
    cleanup?: () => void;
    frame?: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const previewPosition = useRef("");
  const movePreview = (x: number, y: number) => {
    previewPosition.current = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    if (previewRef.current) previewRef.current.style.transform = previewPosition.current;
  };
  const { usesPointerDrag } = handlers;
  const makeTransfer = (transfer: DataTransfer) => {
    transfer.effectAllowed = "copy";
    transfer.setData(WORKSPACE_FILE_MIME, JSON.stringify({
      type: isDirectory ? "directory" : "file",
      workspacePath: root,
      path: row.path,
      relativePath,
      name: row.name,
    }));
    transfer.setData("text/plain", buildFileMentionMarkdown(relativePath, row.name));
    return transfer;
  };
  const updatePointerDrag = (drag: NonNullable<typeof pointerDrag.current>) => {
    drag.candidates ??= fileDropCandidates();
    const target = fileDropTarget(drag.candidates, previewRef.current, drag.x, drag.y);
    movePreview(drag.x, drag.y);
    if (target === drag.target) return;
    drag.target?.dispatchEvent(new DragEvent("dragleave", { bubbles: true, dataTransfer: drag.transfer }));
    drag.target?.removeAttribute("data-file-fusion");
    target?.setAttribute("data-file-fusion", "");
    drag.target = target;
    target?.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: drag.transfer }));
  };
  const finishPointerDrag = (pointerId: number, dropped: boolean) => {
    const drag = pointerDrag.current;
    if (!drag || drag.id !== pointerId) return;
    if (dropped && drag.transfer) updatePointerDrag(drag);
    pointerDrag.current = null;
    drag.cleanup?.();
    if (!drag.transfer) return;
    if (dropped && drag.target && previewRef.current) absorbFile(previewRef.current, drag.target);
    drag.target?.dispatchEvent(new DragEvent(dropped ? "drop" : "dragleave", {
      bubbles: true,
      cancelable: true,
      dataTransfer: drag.transfer,
    }));
    drag.target?.removeAttribute("data-file-fusion");
    setDragging(false);
  };
  const mountPreview = useCallback((node: HTMLDivElement | null) => {
    previewRef.current = node;
    if (node) {
      node.style.transform = previewPosition.current;
      return;
    }
    const drag = pointerDrag.current;
    if (!drag) return;
    // 严格模式会同步重新绑定预览节点，等本轮绑定完成后再清理真正卸载的拖动。
    queueMicrotask(() => {
      if (previewRef.current || pointerDrag.current !== drag) return;
      pointerDrag.current = null;
      drag.cleanup?.();
      drag.target?.removeAttribute("data-file-fusion");
      drag.target?.dispatchEvent(new DragEvent("dragleave", { bubbles: true, dataTransfer: drag.transfer }));
    });
  }, []);
  const rowStyle = {
    ...style,
    "--workspace-file-tree-depth": row.depth,
  } as CSSProperties;
  const guideStyle = getHierarchyGuideStyle(row.depth);
  const statusLabel = gitStatus ? GIT_STATUS_LABELS[gitStatus] : null;
  const indicator = gitStatus ? getGitStatusIndicator(gitStatus) : null;
  const indicatorClass = gitStatus
    ? getGitStatusIndicatorClass(gitStatus)
    : null;
  // 目录名文字色 = 自身状态 ?? 聚合第一优先级（statusStyles.ts:41-51）。
  const displayStatus = gitStatus ?? directoryGitStatuses[0];
  const nameStatusClass = displayStatus
    ? getGitStatusTextClass(displayStatus)
    : null;
  // 目录 loading 中已有 spinner，继续显示聚合圆点会让状态含义混在一起。
  const firstDescendantStatus = directoryGitStatuses[0];
  const showDirectoryDots =
    !row.loading && firstDescendantStatus !== undefined;

  const handleRowClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClick.current && event.detail > 0) return;
    handlers.onSelect(row);
    // 双击（event.detail>1）只保留选中：主要动作用单击执行。
    if (event.detail > 1) return;
    if (isDirectory) {
      handlers.onToggleDirectory(row);
      return;
    }
    if (isDeleted) return;
    handlers.onOpenFile(row, event.currentTarget);
  };

  const rowElement = (
    <div
      role="treeitem"
      aria-expanded={isDirectory ? row.expanded : undefined}
      aria-selected={selected}
      tabIndex={0}
      draggable={!isDeleted && !usesPointerDrag}
      onPointerDown={(event) => {
        suppressClick.current = false;
        if (!usesPointerDrag || isDeleted || !event.isPrimary || event.pointerType !== "mouse" ||
            event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
        pointerDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, target: null, transfer: null };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const drag = pointerDrag.current;
        if (!drag || event.pointerId !== drag.id) return;
        if (!drag.transfer) {
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
          drag.transfer = makeTransfer(new DataTransfer());
          const cancel = () => finishPointerDrag(drag.id, false);
          const escape = (key: KeyboardEvent) => {
            if (key.key === "Escape") {
              key.preventDefault();
              key.stopPropagation();
              cancel();
            }
          };
          window.addEventListener("blur", cancel);
          window.addEventListener("keydown", escape, true);
          drag.cleanup = () => {
            if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
            window.removeEventListener("blur", cancel);
            window.removeEventListener("keydown", escape, true);
          };
          suppressClick.current = true;
          setDragging(true);
        }
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (drag.frame === undefined) {
          drag.frame = requestAnimationFrame(() => {
            drag.frame = undefined;
            updatePointerDrag(drag);
          });
        }
      }}
      onPointerUp={(event) => {
        const drag = pointerDrag.current;
        if (!drag || event.pointerId !== drag.id) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        finishPointerDrag(event.pointerId, true);
      }}
      onPointerCancel={(event) => finishPointerDrag(event.pointerId, false)}
      onLostPointerCapture={(event) => finishPointerDrag(event.pointerId, false)}
      data-file-tree-key={row.key}
      data-hint={relativePath}
      ref={hintImageRef}
      className={[
        // ZCode 原规格（WorkspaceFileTreeRowView :225-232）：行盒 28px
        //（h-7）、字号 text-ui-base（随 --ui-font-size 调整）。
        animateEnter ? treeRowEnterClass : "",
        "relative flex h-7 w-full min-w-0 items-center gap-1.5 rounded-control border pr-2 text-left text-ui-base leading-tight text-ink outline-none transition-[background-color,border-color,box-shadow]",
        isDeleted ? "cursor-default" : "cursor-pointer",
        usesPointerDrag && !isDeleted ? "select-none" : "",
        "pl-[calc(var(--workspace-file-tree-depth)*0.75rem+0.5rem)]",
        "border-transparent",
        selected ? rowSelectedClass : "hover:bg-surface-hover",
        keyboardFocusClass,
      ].join(" ")}
      onClick={handleRowClick}
      onContextMenu={(event) => {
        handlers.onSelect(row);
        handlers.onOpenContextMenu(row, event.clientX, event.clientY, event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "c" &&
          handlers.onCopy &&
          !isDeleted
        ) {
          event.preventDefault();
          handlers.onCopy(row);
          return;
        }
        if (
          event.key === "ContextMenu" ||
          (event.shiftKey && event.key === "F10")
        ) {
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          handlers.onOpenContextMenu(row, bounds.left, bounds.bottom, event.currentTarget);
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          handlers.onSelect(row);
          if (isDirectory) handlers.onToggleDirectory(row);
          else if (!isDeleted) handlers.onOpenFile(row, event.currentTarget);
          return;
        }
        if (isDirectory && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
          event.preventDefault();
          const expand = event.key === "ArrowRight";
          if (row.expanded !== expand) {
            handlers.onSelect(row);
            handlers.onToggleDirectory(row);
          }
        }
      }}
      onDragStart={(event) => {
        if (isDeleted) {
          event.preventDefault();
          return;
        }
        makeTransfer(event.dataTransfer);
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
    >
      {guideStyle && !dragging ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-y-px left-2.5"
          style={guideStyle}
        />
      ) : null}
      <FileEntryLabel
        name={row.name}
        folder={isDirectory ? (row.expanded ? "open" : "closed") : undefined}
        nameClassName={nameStatusClass ?? undefined}
      />
      {indicator !== null && statusLabel !== null ? (
        <span
          data-hint={statusLabel}
          aria-label={statusLabel}
          // ZCode 同位同色：行尾状态标记（U/M/A/D/R，无定宽列，font-bold）。
          className={`ml-auto inline-flex shrink-0 items-center justify-center font-mono text-ui-base font-bold leading-none ${indicatorClass ?? ""}`}
        >
          {indicator}
        </span>
      ) : null}
      {showDirectoryDots ? (
        <span
          data-hint={directoryGitStatuses
            .map((status) => GIT_STATUS_LABELS[status])
            .join(", ")}
          aria-label="●"
          className="ml-1 flex shrink-0 items-center"
        >
          <span
            className={`ui-icon-6 rounded-pill ${firstDescendantStatus ? getGitStatusDotClass(firstDescendantStatus) : ""}`}
          />
        </span>
      ) : null}
      {row.loading ? (
        <Spinner className="ml-2 ui-icon-12 shrink-0 text-ink-subtlest" />
      ) : row.error ? (
        <AlertCircleIcon className="ml-2 ui-icon-12 shrink-0 text-warn" />
      ) : null}
    </div>
  );

  return (
    <div
      className={
        layout === "absolute" ? "absolute left-0 top-0 w-full px-1" : "w-full"
      }
      style={rowStyle}
    >
      {rowElement}
      {usesPointerDrag && dragging && createPortal(
        <div
          ref={mountPreview}
          aria-hidden="true"
          data-file-drag-preview=""
          className="pointer-events-none fixed left-0 top-0 z-[100] flex max-w-[min(20rem,calc(100vw-16px))] rounded-popover border border-line bg-surface px-2.5 py-1.5 text-ui-base text-ink shadow-floating"
        >
          <canvas data-fusion="" width={1} height={1} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
          <span className="relative flex min-w-0"><FileEntryLabel name={row.name} folder={isDirectory ? "closed" : undefined} /></span>
        </div>,
        document.body,
      )}
    </div>
  );
}
