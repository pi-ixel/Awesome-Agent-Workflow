interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const gutterSelector = "[data-annotation-gutter]";
const ignoredText = `${gutterSelector}, [data-file-find-ignore], button`;
const clips = (overflow: string) =>
  /^(auto|scroll|hidden|clip)$/.test(overflow);

export function visibleSelectionAnchor(range: Range) {
  if (range.collapsed || !range.startContainer.isConnected) return undefined;
  const viewport = {
    left: 0,
    right: window.innerWidth,
    top: 0,
    bottom: window.innerHeight,
  };
  const boundsByElement = new Map<Element, Bounds>();
  function boundsFor(element: Element | null): Bounds {
    if (!element || element === document.body) return viewport;
    const cached = boundsByElement.get(element);
    if (cached) return cached;
    const bounds = { ...boundsFor(element.parentElement) };
    const { overflowX, overflowY } = getComputedStyle(element);
    if (clips(overflowX) || clips(overflowY)) {
      const rect = element.getBoundingClientRect();
      if (clips(overflowX)) {
        bounds.left = Math.max(bounds.left, rect.left + element.clientLeft);
        bounds.right = Math.min(
          bounds.right,
          rect.left + element.clientLeft + element.clientWidth,
        );
        const gutter = element.querySelector(`:scope > ${gutterSelector}`);
        if (gutter && getComputedStyle(gutter).position === "sticky")
          bounds.left = Math.max(
            bounds.left,
            gutter.getBoundingClientRect().right,
          );
      }
      if (clips(overflowY)) {
        bounds.top = Math.max(bounds.top, rect.top + element.clientTop);
        bounds.bottom = Math.min(
          bounds.bottom,
          rect.top + element.clientTop + element.clientHeight,
        );
      }
    }
    boundsByElement.set(element, bounds);
    return bounds;
  }

  let firstLine: Bounds | undefined;
  let firstTop = 0;
  function addRects(selection: Range, parent: Element | null) {
    const bounds = boundsFor(parent);
    const gutter = parent?.closest("code")?.previousElementSibling;
    const leftEdge =
      gutter?.matches(gutterSelector) &&
      getComputedStyle(gutter).position === "sticky"
        ? Math.max(bounds.left, gutter.getBoundingClientRect().right)
        : bounds.left;
    for (const rect of selection.getClientRects()) {
      if (firstLine && Math.abs(rect.top - firstTop) > 1) return false;
      const left = Math.max(rect.left, leftEdge);
      const right = Math.min(rect.right, bounds.right);
      const top = Math.max(rect.top, bounds.top);
      const bottom = Math.min(rect.bottom, bounds.bottom);
      if (right <= left || bottom <= top) continue;
      if (firstLine) {
        firstLine.left = Math.min(firstLine.left, left);
        firstLine.right = Math.max(firstLine.right, right);
        firstLine.bottom = Math.max(firstLine.bottom, bottom);
      } else {
        firstLine = { left, right, top, bottom };
        firstTop = rect.top;
      }
    }
    return true;
  }

  const { startContainer, endContainer } = range;
  if (
    startContainer === endContainer &&
    (startContainer instanceof Text ||
      (startContainer instanceof Element &&
        startContainer.children.length === 0))
  ) {
    addRects(
      range,
      startContainer instanceof Element
        ? startContainer
        : startContainer.parentElement,
    );
  } else {
    // Range 的整块矩形可能包含下一行的行号和整列宽度，只测量选中的文本节点。
    const walker = document.createTreeWalker(
      range.commonAncestorContainer,
      NodeFilter.SHOW_TEXT,
    );
    walker.currentNode = startContainer;
    const segment = document.createRange();
    for (
      let node =
        startContainer instanceof Text ? startContainer : walker.nextNode();
      node;
      node = walker.nextNode()
    ) {
      if (range.comparePoint(node, 0) > 0) break;
      if (
        !range.intersectsNode(node) ||
        node.parentElement?.closest(ignoredText)
      )
        continue;
      segment.setStart(node, node === startContainer ? range.startOffset : 0);
      segment.setEnd(
        node,
        node === endContainer
          ? range.endOffset
          : (node.textContent?.length ?? 0),
      );
      if (!segment.collapsed && !addRects(segment, node.parentElement)) break;
    }
  }
  return (
    firstLine && {
      x: (firstLine.left + firstLine.right) / 2,
      top: firstLine.top,
      bottom: firstLine.bottom,
    }
  );
}

/** 拖选松手的位置，记成相对选区的偏移，滚动和换行后仍贴着同一段文字。 */
export interface SelectionRelease {
  readonly dx: number;
  readonly dy: number;
  /** 往上拖选时放在选区上方，往下拖选时放在下方，都不盖住已选文字。 */
  readonly isAbove: boolean;
}

export function measureSelectionRelease(
  range: Range,
  pointer: { readonly x: number; readonly y: number },
): SelectionRelease | undefined {
  const lines = range.getClientRects();
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (!first || !last) return undefined;
  const box = range.getBoundingClientRect();
  const isAbove =
    lines.length > 1 &&
    Math.abs(pointer.y - first.top) < Math.abs(pointer.y - last.bottom);
  const y = isAbove
    ? Math.min(pointer.y, first.top)
    : Math.max(pointer.y, last.bottom);
  return { dx: pointer.x - box.left, dy: y - box.top, isAbove };
}

/** 松手位置滚出可视区时返回 undefined。 */
export function selectionReleaseAnchor(
  range: Range,
  release: SelectionRelease,
  viewport: Element | null,
) {
  if (range.collapsed || !range.startContainer.isConnected) return undefined;
  const box = range.getBoundingClientRect();
  const y = box.top + release.dy;
  const bounds = viewport?.getBoundingClientRect();
  if (bounds && (y < bounds.top || y > bounds.bottom)) return undefined;
  return { x: box.left + release.dx, top: y, bottom: y };
}
