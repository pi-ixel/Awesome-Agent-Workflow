/* global document, window */

// 自动布局随停靠边切换。手动选定后，设置预览和实际小窗始终使用同一组行列数。
function dockGrid({ side, columns, rows }) {
  if (columns && rows) return { columns, rows };
  return side === "top" || side === "bottom"
    ? { columns: 4, rows: 3 }
    : { columns: 3, rows: 4 };
}

// 宽高均为扣除顶栏和边距后可用于工具的空间。
function fitDockGrid(grid, count, width, height, showNames) {
  const columns = Math.max(
    1,
    Math.min(grid.columns, count, Math.floor(width / 62)),
  );
  const needed = Math.ceil(count / columns);
  const minRow = showNames ? 76 : 62;
  const rows = Math.max(
    1,
    Math.min(grid.rows, needed, Math.floor(height / minRow)),
  );
  return { columns, rows, minRow };
}

function createDock({
  root,
  items,
  caption,
  makeIcon,
  open,
  showCenter,
  openSettings,
  hide,
  saveOrder,
  sorting,
}) {
  const list = items.querySelector("#dock-scroll");
  const hint = items.querySelector("#dock-hint");
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let transition;
  let exiting = false;
  const closedScale = 0.21;
  const openFrame = { opacity: 1, transform: "none" };
  let renderedSignature = "";
  root.dataset.parked = "true";

  let pinnedCount = 0;
  let isSaving = false;
  let drag;
  let consumeClick = false;
  let noticeTimer;

  // 名称收在原有标题位置，悬停和键盘切换都不会挤动网格。
  function showHint(target) {
    const button = target
      ?.closest?.(".dock-tile")
      ?.querySelector(".dock-button");
    // 工具中心与默认标题同名，保留标题和数量，避免切换时跳动。
    if (!button || button.dataset.id === "builtin:tools") {
      hint.textContent = "";
      return;
    }
    const name = button.getAttribute("aria-label") ?? "";
    const label = button.querySelector(".dock-name");
    const needsHint =
      root.dataset.showNames !== "true" ||
      label?.textContent !== name ||
      label?.scrollWidth > label?.clientWidth;
    hint.textContent = !drag?.ghost && needsHint ? name : "";
  }
  list.addEventListener("pointerover", (event) => showHint(event.target));
  list.addEventListener("pointerleave", () => showHint(null));
  list.addEventListener("focusin", (event) => showHint(event.target));
  list.addEventListener("focusout", () => showHint(null));

  items.querySelector("#dock-search").addEventListener("click", showCenter);
  items.querySelector("#dock-settings").addEventListener("click", openSettings);
  root.addEventListener("pointerdown", (event) => {
    consumeClick = false;
    if (!exiting && event.target === root) hide?.();
  });
  root.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (!drag && !event.target.closest("button")) openSettings();
  });

  function notice(text = "", isError = false) {
    window.clearTimeout(noticeTimer);
    caption.textContent = text;
    caption.toggleAttribute("data-error", isError);
    if (text && !drag?.ghost)
      noticeTimer = window.setTimeout(() => notice(), isError ? 2500 : 1000);
  }

  function setPin(tile, isPinned) {
    const pin = tile.querySelector(".dock-pin");
    tile.dataset.pinned = String(isPinned);
    pin.title = isPinned ? "取消置顶" : "置顶";
    pin.setAttribute(
      "aria-label",
      `${pin.title} ${tile.querySelector(".dock-button").getAttribute("aria-label")}`,
    );
    pin.setAttribute("aria-pressed", String(isPinned));
  }

  function createTile(entry, displayName) {
    const tile = document.createElement("div");
    tile.className = "dock-tile";
    tile.dataset.id = entry.id;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dock-button";
    button.dataset.id = entry.id;
    button.title = `${entry.name} · 拖动排序`;
    button.setAttribute("aria-label", entry.name);
    button.setAttribute("aria-description", "按住 Ctrl 再按方向键调整顺序");
    const label = document.createElement("span");
    label.className = "dock-name";
    label.textContent = displayName;
    button.append(makeIcon(entry), label);
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "dock-pin";
    pin.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.7 2.95 6.08 6.72.92-4.88 4.7 1.18 6.66-5.97-3.19-5.97 3.19 1.18-6.66-4.88-4.7 6.72-.92Z"/></svg>';
    tile.append(button, pin);
    setPin(tile, Boolean(entry.pinned));
    return tile;
  }

  let grid = dockGrid({});
  let visibleColumns = 1;

  // 工作区过小时才压缩列数。滚动、拖动命中与键盘导航共享实际列数。
  function sizeRows() {
    const height = list.clientHeight;
    if (!height || !list.clientWidth) return;
    const { columns, rows, minRow } = fitDockGrid(
      grid,
      list.childElementCount,
      list.clientWidth,
      height,
      root.dataset.showNames === "true",
    );
    visibleColumns = columns;
    root.style.setProperty("--dock-columns", String(columns));
    // 窗口切换尺寸期间，少量图标的点击区不随旧窗口无限拉高。
    const row = Math.max(minRow, Math.min(124, height / rows));
    root.style.setProperty("--dock-row", row + "px");
    root.toggleAttribute("data-roomy", row >= 96);
  }
  if (window.ResizeObserver) new window.ResizeObserver(sizeRows).observe(list);

  function animateFrom(tile, before) {
    const after = tile.getBoundingClientRect();
    const x = before.left - after.left;
    const y = before.top - after.top;
    if ((!x && !y) || Math.abs(y) > list.clientHeight) return;
    tile.animate(
      [{ transform: `translate3d(${x}px, ${y}px, 0)` }, { transform: "none" }],
      { duration: 185, easing: "cubic-bezier(.2,.78,.24,1)" },
    );
  }

  // 只对可见的、被挤动的邻居做 FLIP。连跨多格时先采样当前动画帧，避免回到上一格再启程。
  function place(tile, from, to) {
    if (from === to || list.children[to] === tile) return;
    const frames = [];
    if (!motion?.matches && tile.animate) {
      const count = visibleColumns;
      const height = parseFloat(window.getComputedStyle(list).gridAutoRows);
      const start = Math.max(
        Math.min(from, to),
        Math.floor(list.scrollTop / height) * count,
      );
      const end = Math.min(
        Math.max(from, to),
        Math.ceil((list.scrollTop + list.clientHeight) / height) * count - 1,
      );
      for (let i = start; i <= end; i++) {
        const neighbor = list.children[i];
        if (neighbor !== tile || !drag?.ghost)
          frames.push([neighbor, neighbor.getBoundingClientRect()]);
      }
      for (const [neighbor] of frames)
        for (const animation of neighbor.getAnimations()) animation.cancel();
    }
    list.insertBefore(tile, list.children[to + Number(to > from)] ?? null);
    for (const [neighbor, before] of frames) animateFrom(neighbor, before);
  }

  // 置顶项始终是连续前缀。把单个图标拖过边界，只改变它自己的置顶状态。
  function countAfterMove(from, to) {
    return pinnedCount + Number(to < pinnedCount) - Number(from < pinnedCount);
  }
  function describePosition(from, to) {
    const prefix =
      to < pinnedCount ? "置顶 · " : from < pinnedCount ? "取消置顶 · " : "";
    return `${prefix}第 ${to + 1} 位`;
  }

  // 换位动画尚未结束时，scrollIntoView 读到的是旧位置。按最终布局露出整格。
  function reveal(tile) {
    const top = tile.offsetTop;
    const bottom = top + tile.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }

  async function commit(tile, from, to, count) {
    if (isSaving || (to === from && count === pinnedCount)) return;
    const previousCount = pinnedCount;
    const focus = tile.contains(document.activeElement)
      ? document.activeElement
      : null;
    place(tile, from, to);
    pinnedCount = count;
    setPin(tile, to < pinnedCount);
    focus?.focus({ preventScroll: true });
    reveal(tile);
    isSaving = true;
    try {
      await saveOrder(
        Array.from(list.children, (item) => item.dataset.id),
        pinnedCount,
      );
      if (list.contains(tile)) renderedSignature = "";
    } catch (error) {
      if (!list.contains(tile)) return;
      place(tile, to, from);
      pinnedCount = previousCount;
      setPin(tile, from < pinnedCount);
      focus?.focus({ preventScroll: true });
      reveal(tile);
      notice(error?.message || "无法保存排序，已恢复原顺序", true);
    } finally {
      isSaving = false;
    }
  }

  list.addEventListener("click", (event) => {
    const tile = event.target.closest(".dock-tile");
    if (exiting || !tile || drag?.ghost || (consumeClick && event.detail))
      return;
    if (event.target.closest(".dock-button")) {
      open(tile.dataset.id);
    } else if (event.target.closest(".dock-pin") && !isSaving) {
      const from = [...list.children].indexOf(tile);
      const isPinned = from < pinnedCount;
      void commit(
        tile,
        from,
        isPinned ? pinnedCount - 1 : 0,
        pinnedCount + (isPinned ? -1 : 1),
      );
    }
  });
  list.addEventListener("keydown", (event) => {
    const tile = event.target.closest(".dock-tile");
    if (!tile || event.altKey || event.metaKey || drag) return;
    const from = [...list.children].indexOf(tile);
    const count = visibleColumns;
    const last = list.childElementCount - 1;
    const to = {
      Home: 0,
      End: last,
      ArrowLeft: from - 1,
      ArrowRight: from + 1,
      ArrowUp: from - count,
      ArrowDown: from + count,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (to < 0 || to > last || to === from) return;
    if (event.ctrlKey && !isSaving) {
      notice(describePosition(from, to));
      void commit(tile, from, to, countAfterMove(from, to));
    } else if (!event.ctrlKey) {
      list.children[to].querySelector(".dock-button").focus();
    }
  });

  function startDrag() {
    const { tile, pointerId, originX, originY } = drag;
    consumeClick = true;
    transition?.cancel();
    transition = undefined;
    // 捕获到稳定的容器上，图标换位时会被移出再插回 DOM。
    list.setPointerCapture?.(pointerId);
    const bounds = tile.getBoundingClientRect();
    drag.dx = originX - bounds.left;
    drag.dy = originY - bounds.top;
    const ghost = document.createElement("div");
    ghost.className = "dock-ghost";
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.width = `${bounds.width}px`;
    ghost.style.height = `${bounds.height}px`;
    for (const child of tile.querySelector(".dock-button").children)
      ghost.append(child.cloneNode(true));
    drag.ghost = ghost;
    showHint(null);
    tile.dataset.dragging = "true";
    root.dataset.sorting = "true";
    root.append(ghost);
    sorting(true);
    notice(describePosition(drag.from, drag.to));
    paintDrag();
    scheduleDrag();
  }

  function scheduleDrag() {
    drag.frame ??= window.requestAnimationFrame((time) => {
      drag.frame = undefined;
      paintDrag(time);
    });
  }

  function paintDrag(time) {
    const { x, y, tile, ghost } = drag;
    const bounds = list.getBoundingClientRect();
    if (time !== undefined) {
      // 距离上下边缘越近，滚动越快，按实际帧间隔积分。
      const speed =
        Math.min(1, Math.max(0, 1 - (bounds.bottom - y) / 28)) -
        Math.min(1, Math.max(0, 1 - (y - bounds.top) / 28));
      const elapsed = Math.min(32, time - (drag.time ?? time - 16));
      const before = list.scrollTop;
      list.scrollTop += speed * elapsed * 0.75;
      if (list.scrollTop !== before) scheduleDrag();
      drag.time = time;
    }

    // 用布局格坐标命中，邻居正在播放的动画不影响落点。
    const count = visibleColumns;
    const column = Math.min(
      count - 1,
      Math.max(
        0,
        Math.floor(
          ((x - bounds.left - list.clientLeft) * count) / list.clientWidth,
        ),
      ),
    );
    const height = parseFloat(window.getComputedStyle(list).gridAutoRows);
    const localY = Math.min(list.clientHeight - 1, Math.max(0, y - bounds.top));
    const row = Math.floor((localY + list.scrollTop) / height);
    const to = Math.min(list.childElementCount - 1, row * count + column);
    if (to !== drag.to) {
      place(tile, drag.to, to);
      drag.to = to;
      notice(describePosition(drag.from, to));
    }
    ghost.style.transform = `translate3d(${x - drag.dx}px, ${y - drag.dy}px, 0)${motion?.matches ? "" : " scale(1.06)"}`;
  }

  function finishDrag(shouldSave = false) {
    if (!drag) return;
    const { tile, ghost, pointerId, from, to, frame, hold } = drag;
    window.clearTimeout(hold);
    window.cancelAnimationFrame(frame);
    if (!ghost) {
      drag = undefined;
      return;
    }
    if (!shouldSave) {
      place(tile, to, from);
      list.scrollTop = drag.scrollTop;
    }
    const before = ghost.getBoundingClientRect();
    ghost.remove();
    delete tile.dataset.dragging;
    delete root.dataset.sorting;
    drag = undefined;
    if (list.hasPointerCapture?.(pointerId))
      list.releasePointerCapture(pointerId);
    sorting(false);
    notice();
    if (shouldSave) void commit(tile, from, to, countAfterMove(from, to));
    if (!motion?.matches && tile.animate) animateFrom(tile, before);
  }

  list.addEventListener("pointerdown", (event) => {
    const button = event.target.closest(".dock-button");
    if (!button || event.button !== 0 || drag || isSaving || exiting) return;
    const tile = button.parentElement;
    const from = [...list.children].indexOf(tile);
    drag = {
      tile,
      from,
      scrollTop: list.scrollTop,
      to: from,
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      x: event.clientX,
      y: event.clientY,
    };
    // 触摸屏先允许正常纵向滚动，长按后才接管手势。
    if (event.pointerType === "touch")
      drag.hold = window.setTimeout(startDrag, 280);
  });
  list.addEventListener(
    "touchmove",
    (event) => {
      if (drag?.ghost && event.cancelable) event.preventDefault();
    },
    { passive: false },
  );
  window.addEventListener("pointermove", (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.pointerType === "mouse" && !(event.buttons & 1)) {
      finishDrag();
      return;
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.ghost) {
      scheduleDrag();
    } else if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) >= 6) {
      if (event.pointerType === "touch") finishDrag();
      else startDrag();
    }
  });
  window.addEventListener("pointerup", (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.ghost) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      paintDrag();
    }
    finishDrag(true);
  });
  function cancelPointer(event) {
    if (drag?.pointerId === event.pointerId) finishDrag();
  }
  window.addEventListener("pointercancel", cancelPointer);
  list.addEventListener("lostpointercapture", (event) => {
    if (event.target === list) cancelPointer(event);
  });
  window.addEventListener("blur", () => finishDrag());
  window.addEventListener(
    "keydown",
    (event) => {
      if (!drag || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      consumeClick = true;
      finishDrag();
    },
    true,
  );
  motion?.addEventListener("change", () => {
    if (!motion.matches) return;
    if (exiting) {
      transition?.finish();
      return;
    }
    transition?.cancel();
    transition = undefined;
  });

  function currentFrame() {
    if (!transition) return openFrame;
    const { opacity, transform } = window.getComputedStyle(items);
    return { opacity: Number(opacity), transform };
  }

  function move(keyframes, timing) {
    transition?.cancel();
    transition = undefined;
    if (!motion?.matches && items.animate) {
      transition = items.animate(keyframes, timing);
    }
  }

  function isVertical() {
    return root.dataset.side === "left" || root.dataset.side === "right";
  }

  // 近端贴住手柄，远端向屏幕内翻开。透视距离随面板深度变化。
  function panelTransform(scale, shift, tilt = 0) {
    const vertical = isVertical();
    const depth = vertical ? items.offsetWidth : items.offsetHeight;
    const side = root.dataset.side;
    const direction = side === "top" || side === "left" ? -1 : 1;
    const translate = vertical ? "translateX" : "translateY";
    const rotate = vertical ? "rotateY" : "rotateX";
    const angle = tilt * direction * (vertical ? 1 : -1);
    return `${translate}(${shift * direction}px) perspective(${Math.max(1, depth)}px) ${rotate}(${angle}deg) scale(${scale})`;
  }

  function foldedTransform() {
    return panelTransform(closedScale, 3, 19);
  }

  // 从平行于贴边条的轴读取缩放，避开透视倾角对另一轴的影响。
  function foldedFraction(frame) {
    if (frame.transform === "none") return 0;
    const matrix = new window.DOMMatrixReadOnly(frame.transform);
    const scale = isVertical() ? matrix.d : matrix.a;
    return Math.min(
      1,
      Math.max(1 - frame.opacity, (1 - scale) / (1 - closedScale)),
    );
  }

  function expand(from, distance) {
    const width = items.offsetWidth;
    const height = items.offsetHeight;
    // #dock-items 四周各留 4px。回弹时把增量平分到两边，再留一像素防止取整裁切。
    const extra = Math.min(0.03, 7 / Math.max(1, width, height)) * distance;
    const shift = (extra * (isVertical() ? width : height)) / 2;
    move(
      [
        {
          ...from,
          offset: 0,
          easing: "cubic-bezier(.28,.30,.46,1)",
        },
        { opacity: 1, offset: 0.18 },
        {
          transform: panelTransform(1 + extra, shift),
          offset: 0.6,
          easing: "cubic-bezier(.32,0,.36,1)",
        },
        openFrame,
      ],
      { duration: 105 + 290 * Math.sqrt(distance), fill: "backwards" },
    );
  }

  return {
    setStyle({ theme, opacity, showNames, side, columns, rows }) {
      grid = dockGrid({ side, columns, rows });
      root.dataset.dockTheme = theme;
      root.dataset.showNames = String(showNames === true);
      const clamped = Math.min(100, Math.max(20, Math.round(opacity)));
      const tileAlpha = Math.min(100, Math.round(52 + clamped * 0.48));
      root.style.setProperty("--dock-alpha", `${clamped}%`);
      root.style.setProperty("--dock-tile-alpha", `${tileAlpha}%`);
    },
    render(entries, side) {
      root.dataset.side = side;

      const signature = JSON.stringify(
        entries.map(({ id, name, icon, glyph, tone, pinned }) => [
          id,
          name,
          icon,
          glyph,
          tone,
          pinned,
        ]),
      );
      if (signature === renderedSignature) {
        sizeRows();
        return;
      }
      finishDrag();
      showHint(null);
      renderedSignature = signature;
      items.querySelector("#dock-count").textContent = String(entries.length);
      const scroll = list.scrollTop;
      pinnedCount = entries.filter((entry) => entry.pinned).length;
      // 短标签只用于示例工具。重名时保留原名，提示和无障碍名称始终保留全称。
      const names = new Set(entries.map((entry) => entry.name));
      list.replaceChildren(
        ...entries.map((entry) => {
          const short = entry.name.replace(/\s*(?:（示例）|\(示例\))$/, "");
          return createTile(
            entry,
            short && !names.has(short) ? short : entry.name,
          );
        }),
      );
      sizeRows();
      list.scrollTop = scroll;
    },
    enter() {
      if (root.dataset.parked !== "true") return;
      // 完全收起后再次打开，先显示置顶工具。退出动画中途折返则保持滚动位置。
      list.scrollTop = 0;
      delete root.dataset.parked;
      // 第一帧就显示图标和面板，只有收起时才完全淡出。
      expand({ transform: foldedTransform(), opacity: 1 }, 1);
    },
    async exit(duration) {
      if (exiting || root.dataset.parked === "true") return false;
      exiting = true;
      finishDrag();
      // 先采样再取消旧动画，即使刚弹出未走完就立即移开鼠标，也直接从当前帧丝滑折返收起。
      const from = currentFrame();
      // 收束时保留图标和轮廓，直到靠近贴边条才淡出。
      move(
        [
          { ...from, easing: "cubic-bezier(.28,.32,.58,.88)" },
          { opacity: from.opacity, offset: 0.68 },
          { transform: foldedTransform(), opacity: 0 },
        ],
        { duration: duration * (1 - 0.6 * foldedFraction(from)), fill: "both" },
      );
      const animation = transition;
      if (!animation) return true;
      return animation.finished.then(
        () => exiting && transition === animation,
        () => false,
      );
    },
    resume() {
      if (!exiting) return;
      exiting = false;
      const from = currentFrame();
      expand(from, foldedFraction(from));
    },
    park() {
      transition?.cancel();
      transition = undefined;
      finishDrag();
      notice();
      showHint(null);
      exiting = false;
      root.dataset.parked = "true";
    },
  };
}

window.launcherDock = {
  create: createDock,
  grid: dockGrid,
  fitGrid: fitDockGrid,
};
