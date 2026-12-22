/* global document, window */

function bindDrag(items, drag) {
  let hold;
  let origin;
  let consumeClick = false;
  function cancelHold() {
    window.clearTimeout(hold);
    hold = undefined;
    origin = undefined;
  }
  items.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    cancelHold();
    consumeClick = false;
    if (event.target.closest(".dock-step")) return;
    origin = [event.clientX, event.clientY];
    hold = window.setTimeout(() => {
      cancelHold();
      consumeClick = true;
      drag();
    }, 260);
  });
  items.addEventListener("pointermove", (event) => {
    if (
      origin &&
      Math.hypot(event.clientX - origin[0], event.clientY - origin[1]) > 8
    )
      cancelHold();
  });
  for (const event of ["pointerup", "pointercancel", "pointerleave"])
    items.addEventListener(event, cancelHold);
  items.addEventListener(
    "click",
    (event) => {
      if (!consumeClick || !event.detail) return;
      consumeClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
}

function orderedEntries(entries) {
  return entries
    .slice()
    .sort(
      (left, right) =>
        Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) ||
        (left.pinned
          ? left.pinOrder - right.pinOrder
          : (right.recent ?? 0) - (left.recent ?? 0)),
    );
}
function searchIcon() {
  const more = document.createElement("span");
  more.className = "item-mark dock-more";
  more.setAttribute("aria-hidden", "true");
  more.innerHTML =
    '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1.2"/><rect x="14" y="4" width="6" height="6" rx="1.2"/><rect x="4" y="14" width="6" height="6" rx="1.2"/><rect x="14" y="14" width="6" height="6" rx="1.2"/></svg>';
  return more;
}

function createDock({
  root,
  items,
  caption,
  makeIcon,
  open,
  showCenter,
  openSettings,
  drag,
  hide,
}) {
  const list = items.querySelector("#dock-scroll");
  const prev = items.querySelector("#dock-prev");
  const next = items.querySelector("#dock-next");
  let vertical = true;
  let current = null;
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let pointer = null;
  const weights = new Map();
  let needsSample = false;
  let frame;
  let previousTime;
  let transition;
  let exiting = false;
  const closedScale = 0.38;
  const openFrame = { opacity: 1, transform: "none" };
  const closedFrame = {
    opacity: 0,
    transform: `translate3d(var(--dock-slide-x), var(--dock-slide-y), 0) scale(${closedScale})`,
  };
  let renderedSignature = "";
  root.dataset.parked = "true";
  items.append(createButton("搜索全部功能", searchIcon(), showCenter));
  bindDrag(items, drag);
  root.addEventListener("pointerdown", (event) => {
    if (event.target === root) hide?.();
  });
  root.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openSettings?.();
  });

  // 与原生 dock_length 对齐：首尾留白 22px，搜索占一格。将零头均分给
  // 两个翻页按钮，滚动结束后两端都能显示完整图标。
  const pitch = 54;
  let pageSize = 0;
  function syncLayout() {
    const room = (vertical ? root.clientHeight : root.clientWidth) - 22 - pitch;
    pageSize = Math.floor((room - 2 * 24) / pitch);
    prev.hidden = next.hidden =
      room >= list.childElementCount * pitch || pageSize < 1;
    if (!prev.hidden) {
      const step = (room - pageSize * pitch) / 2;
      items.style.setProperty("--step-size", `${step}px`);
    }
    syncPaging();
    positionCaption(current);
  }

  function syncPaging() {
    if (prev.hidden) return;
    const offset = vertical ? list.scrollTop : list.scrollLeft;
    const limit = vertical
      ? list.scrollHeight - list.clientHeight
      : list.scrollWidth - list.clientWidth;
    prev.disabled = offset <= 0.5;
    next.disabled = limit - offset <= 0.5;
  }

  function turnPage(direction) {
    list.scrollBy({
      [vertical ? "top" : "left"]: direction * pageSize * pitch,
      behavior: motion?.matches ? "instant" : "smooth",
    });
  }
  prev.addEventListener("click", () => turnPage(-1));
  next.addEventListener("click", () => turnPage(1));
  if (window.ResizeObserver)
    new window.ResizeObserver(syncLayout).observe(root);

  function positionCaption(button) {
    if (!button) return;
    const rootW = root.clientWidth;
    const rootH = root.clientHeight;
    const btnW = button.offsetWidth;
    const btnH = button.offsetHeight;
    // 优先使用不受 CSS transform 入场缩放/位移影响的布局坐标，避免弹出动画期间标签跳动。
    if (rootW > 0 && rootH > 0 && btnW > 0 && btnH > 0) {
      const isInList = button.parentElement === list;
      if (vertical) {
        const labelHeight = caption.offsetHeight || 26;
        const center =
          items.offsetTop +
          (isInList ? list.offsetTop - list.scrollTop : 0) +
          button.offsetTop +
          btnH / 2;
        const maxTop = Math.max(6, rootH - labelHeight - 6);
        const top = Math.max(6, Math.min(center - labelHeight / 2, maxTop));
        caption.style.setProperty("--caption-top", `${Math.round(top)}px`);
      } else {
        const labelWidth = caption.offsetWidth || 72;
        const center =
          items.offsetLeft +
          (isInList ? list.offsetLeft - list.scrollLeft : 0) +
          button.offsetLeft +
          btnW / 2;
        const maxLeft = Math.max(6, rootW - labelWidth - 6);
        const left = Math.max(6, Math.min(center - labelWidth / 2, maxLeft));
        caption.style.setProperty("--caption-left", `${Math.round(left)}px`);
      }
      return;
    }
    const bounds = root.getBoundingClientRect();
    const anchor = button.getBoundingClientRect();
    if (vertical) {
      const labelHeight = caption.offsetHeight || 26;
      const center = anchor.top - bounds.top + anchor.height / 2;
      const maxTop = Math.max(6, bounds.height - labelHeight - 6);
      const top = Math.max(6, Math.min(center - labelHeight / 2, maxTop));
      caption.style.setProperty("--caption-top", `${Math.round(top)}px`);
    } else {
      const labelWidth = caption.offsetWidth || 72;
      const center = anchor.left - bounds.left + anchor.width / 2;
      const maxLeft = Math.max(6, bounds.width - labelWidth - 6);
      const left = Math.max(6, Math.min(center - labelWidth / 2, maxLeft));
      caption.style.setProperty("--caption-left", `${Math.round(left)}px`);
    }
  }

  function showCaption(button) {
    if (current === button) return;
    current = button;
    const text = button?.getAttribute("aria-label") ?? "";
    caption.textContent = text;
    if (button && text) {
      caption.dataset.open = "true";
      positionCaption(button);
    } else {
      delete caption.dataset.open;
    }
  }

  function requestPaint() {
    frame ??= window.requestAnimationFrame(paint);
  }

  function paint(now) {
    frame = undefined;
    const elapsed = Math.min(40, now - (previousTime ?? now - 16));
    previousTime = now;
    if (needsSample) {
      needsSample = false;
      // 只采样指针附近两格，已滑出的图标缓动归零后退出计算。
      for (const weight of weights.values()) weight.target = 0;
      if (pointer !== null && !motion?.matches) {
        const { button, position } = pointer;
        const before = button.previousElementSibling;
        const after = button.nextElementSibling;
        for (const item of [
          before?.previousElementSibling,
          before,
          button,
          after,
          after?.nextElementSibling,
        ]) {
          if (!item?.matches(".dock-button")) continue;
          const rect = item.getBoundingClientRect();
          const size = vertical ? rect.height : rect.width;
          const center = (vertical ? rect.top : rect.left) + size / 2;
          const strength = Math.max(
            0,
            1 - Math.abs(position - center) / (size * 2),
          );
          if (!strength) continue;
          weights.set(item, {
            value: weights.get(item)?.value ?? 0,
            target: strength * strength * (3 - 2 * strength),
          });
        }
      }
    }
    // 以实际帧间隔计算阻尼，防止不同刷新率下手感不一致。
    const ease = motion?.matches ? 1 : 1 - Math.exp(-elapsed / 35);
    let moving = false;
    for (const [button, weight] of weights) {
      const { value: previous, target } = weight;
      const gap = target - previous;
      const value = Math.abs(gap) > 0.006 ? previous + gap * ease : target;
      if (value === previous) continue;
      weight.value = value;
      if (!value) weights.delete(button);
      button.style.setProperty("--dock-weight", String(value));
      moving ||= value !== target;
    }
    if (moving) requestPaint();
    else previousTime = undefined;
  }

  function aim(next) {
    pointer = next;
    needsSample = true;
    requestPaint();
  }

  items.addEventListener("pointermove", (event) => {
    const hovered = event.target.closest(".dock-button");
    showCaption(hovered);
    if (event.pointerType !== "touch" && !motion?.matches)
      aim(
        hovered
          ? {
              button: hovered,
              position: vertical ? event.clientY : event.clientX,
            }
          : null,
      );
  });
  function resetMagnification() {
    showCaption(null);
    aim(null);
  }
  items.addEventListener("pointerleave", resetMagnification);
  list.addEventListener("scroll", () => {
    syncPaging();
    if (current?.matches(":focus-visible")) {
      positionCaption(current);
      aim(null);
    } else resetMagnification();
  });
  motion?.addEventListener("change", () => {
    if (motion.matches) {
      transition?.cancel();
      transition = undefined;
      resetMagnification();
    }
  });
  let wheelRemainder = 0;
  let lastWheelAt = 0;
  items.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey) return;
      const isHorizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      // 原生滚动方向相同时保留触控板惯性；箭头和搜索按钮上的滚轮也转给列表。
      if (list.contains(event.target) && isHorizontal !== vertical) return;
      const delta = isHorizontal ? event.deltaX : event.deltaY;
      event.preventDefault();
      const length = vertical ? list.clientHeight : list.clientWidth;
      const scale =
        event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? length : 1;
      // 对换轴滚动合并同一手势的小增量，否则强制吸附会让触控板每 1px 都翻一格。
      if (event.timeStamp - lastWheelAt > 160) wheelRemainder = 0;
      lastWheelAt = event.timeStamp;
      wheelRemainder += delta * scale;
      const distance = Math.round(wheelRemainder / pitch) * pitch;
      if (!distance) return;
      wheelRemainder -= distance;
      list.scrollBy({
        [vertical ? "top" : "left"]: distance,
      });
    },
    { passive: false },
  );
  items.addEventListener("focusin", (event) =>
    showCaption(event.target.closest(".dock-button")),
  );
  items.addEventListener("focusout", (event) =>
    showCaption(event.relatedTarget?.closest?.(".dock-button") ?? null),
  );
  list.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const button = event.target.closest(".dock-button");
    if (!button) return;
    const target = {
      Home: list.firstElementChild,
      End: list.lastElementChild,
      [vertical ? "ArrowUp" : "ArrowLeft"]: button.previousElementSibling,
      [vertical ? "ArrowDown" : "ArrowRight"]: button.nextElementSibling,
    }[event.key];
    if (!target) return;
    event.preventDefault();
    target.focus();
  });

  function createButton(name, icon, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dock-button";
    button.setAttribute("aria-label", name);
    button.append(icon);
    button.addEventListener("click", action);
    return button;
  }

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

  function expand(from, distance) {
    const length = vertical ? items.offsetHeight : items.offsetWidth;
    // 长工具栏的回弹限制在窗口留白内，折返越早，回弹幅度越小。
    const peak = 1 + Math.min(0.034, 8 / Math.max(1, length)) * distance;
    move(
      [
        {
          ...from,
          offset: 0,
          easing: "cubic-bezier(.32,.12,.45,1)",
        },
        { opacity: 1, offset: 0.26 },
        {
          transform: `scale(${peak})`,
          offset: 0.64,
          easing: "cubic-bezier(.22,.68,.35,1)",
        },
        openFrame,
      ],
      { duration: 110 + 230 * Math.sqrt(distance), fill: "backwards" },
    );
  }

  return {
    setStyle({ theme, opacity }) {
      root.dataset.dockTheme = theme;
      const clamped = Math.min(100, Math.max(20, Math.round(opacity)));
      const tileAlpha = Math.min(100, Math.round(52 + clamped * 0.48));
      root.style.setProperty("--dock-alpha", `${clamped}%`);
      root.style.setProperty("--dock-tile-alpha", `${tileAlpha}%`);
    },
    render(entries, side) {
      root.dataset.side = side;
      vertical = side === "left" || side === "right";
      const ordered = orderedEntries(entries);
      const signature = JSON.stringify([
        side,
        ordered.map(({ id, name, icon, glyph, tone }) => [
          id,
          name,
          icon,
          glyph,
          tone,
        ]),
      ]);

      if (signature !== renderedSignature) {
        const scroll = vertical ? list.scrollTop : list.scrollLeft;
        resetMagnification();
        renderedSignature = signature;
        const buttons = ordered.map((entry) => {
          const button = createButton(entry.name, makeIcon(entry), () =>
            open(entry.id),
          );
          button.dataset.id = entry.id;
          return button;
        });
        list.replaceChildren(...buttons);
        syncLayout();
        if (vertical) list.scrollTop = scroll;
        else list.scrollLeft = scroll;
        syncPaging();
      }
    },
    enter() {
      if (root.dataset.parked !== "true") return;
      delete root.dataset.parked;
      expand(closedFrame, 1);
    },
    async exit(duration) {
      if (exiting || root.dataset.parked === "true") return false;
      exiting = true;
      resetMagnification();
      // 先采样再取消旧动画，即使刚弹出未走完就立即移开鼠标，也直接从当前帧丝滑折返收起。
      const from = currentFrame();
      move([{ ...from, easing: "cubic-bezier(.22,.68,.36,1)" }, closedFrame], {
        duration,
        fill: "both",
      });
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
      const scale =
        from.transform === "none"
          ? 1
          : new window.DOMMatrixReadOnly(from.transform).a;
      const distance = Math.min(
        1,
        Math.max(1 - from.opacity, (1 - scale) / (1 - closedScale)),
      );
      expand(from, distance);
    },
    park() {
      transition?.cancel();
      transition = undefined;
      if (frame !== undefined) {
        window.cancelAnimationFrame(frame);
        frame = undefined;
      }
      exiting = false;
      pointer = null;
      needsSample = false;
      previousTime = undefined;
      showCaption(null);
      for (const button of weights.keys())
        button.style.setProperty("--dock-weight", "0");
      weights.clear();
      root.dataset.parked = "true";
    },
  };
}

window.launcherDock = { create: createDock, orderedEntries, searchIcon };
