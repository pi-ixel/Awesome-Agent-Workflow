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
  let buttons = [];
  let vertical = true;
  let current = null;
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let pointer = null;
  let targets = [];
  let weights = [];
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
  bindDrag(items, drag);
  root.addEventListener("pointerdown", (event) => {
    if (event.target === root) hide?.();
  });
  root.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openSettings?.();
  });

  function positionCaption(button) {
    if (!button) return;
    const rootW = root.clientWidth;
    const rootH = root.clientHeight;
    const btnW = button.offsetWidth;
    const btnH = button.offsetHeight;
    // 优先使用不受 CSS transform 入场缩放/位移影响的布局坐标，避免弹出动画期间标签跳动。
    if (rootW > 0 && rootH > 0 && btnW > 0 && btnH > 0) {
      if (vertical) {
        const labelHeight = caption.offsetHeight || 26;
        const center =
          items.offsetTop + button.offsetTop - items.scrollTop + btnH / 2;
        const maxTop = Math.max(6, rootH - labelHeight - 6);
        const top = Math.max(6, Math.min(center - labelHeight / 2, maxTop));
        caption.style.setProperty("--caption-top", `${Math.round(top)}px`);
      } else {
        const labelWidth = caption.offsetWidth || 72;
        const center =
          items.offsetLeft + button.offsetLeft - items.scrollLeft + btnW / 2;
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
      // 以等距的原始命中区为基准，图标跟随时不会推挤相邻按钮。
      const centers = buttons.slice(0, 2).map((button) => {
        const rect = button.getBoundingClientRect();
        return vertical
          ? rect.top + rect.height / 2
          : rect.left + rect.width / 2;
      });
      const pitch = centers[1] - centers[0] || 54;
      targets = buttons.map((_, index) => {
        if (pointer === null || motion?.matches) return 0;
        const distance = Math.abs(pointer - centers[0] - index * pitch);
        const strength = Math.max(0, 1 - distance / (pitch * 1.8));
        return strength * strength * (3 - 2 * strength);
      });
    }
    // 以实际帧间隔计算阻尼，防止不同刷新率下手感不一致。
    const ease = motion?.matches ? 1 : 1 - Math.exp(-elapsed / 35);
    let moving = false;
    buttons.forEach((button, index) => {
      const previous = weights[index] ?? 0;
      const target = targets[index] ?? 0;
      const gap = target - previous;
      const value = Math.abs(gap) > 0.006 ? previous + gap * ease : target;
      if (value === previous) return;
      weights[index] = value;
      button.style.setProperty("--dock-weight", String(value));
      moving ||= value !== target;
    });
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
      aim(hovered ? (vertical ? event.clientY : event.clientX) : null);
  });
  function resetMagnification() {
    showCaption(null);
    aim(null);
  }
  items.addEventListener("pointerleave", resetMagnification);
  items.addEventListener("scroll", resetMagnification);
  motion?.addEventListener("change", () => {
    if (motion.matches) {
      transition?.cancel();
      transition = undefined;
      resetMagnification();
    }
  });
  items.addEventListener(
    "wheel",
    (event) => {
      const horizontalOverflow = items.scrollWidth - items.clientWidth;
      if (
        vertical ||
        horizontalOverflow <= 0 ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      )
        return;
      event.preventDefault();
      const scale =
        event.deltaMode === 1
          ? 24
          : event.deltaMode === 2
            ? items.clientWidth
            : 1;
      items.scrollLeft += event.deltaY * scale;
    },
    { passive: false },
  );
  items.addEventListener("focusin", (event) =>
    showCaption(event.target.closest(".dock-button")),
  );
  items.addEventListener("focusout", (event) =>
    showCaption(event.relatedTarget?.closest?.(".dock-button") ?? null),
  );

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
      const scroll = vertical ? items.scrollTop : items.scrollLeft;
      const ordered = entries
        .slice()
        .sort(
          (left, right) =>
            Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) ||
            (left.pinned
              ? left.pinOrder - right.pinOrder
              : (right.recent ?? 0) - (left.recent ?? 0)),
        );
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

      if (signature !== renderedSignature || buttons.length === 0) {
        resetMagnification();
        renderedSignature = signature;
        buttons = ordered.map((entry) => {
          const button = createButton(entry.name, makeIcon(entry), () =>
            open(entry.id),
          );
          button.dataset.id = entry.id;
          return button;
        });
        const more = document.createElement("span");
        more.className = "item-mark dock-more";
        more.setAttribute("aria-hidden", "true");
        more.innerHTML =
          '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1.2"/><rect x="14" y="4" width="6" height="6" rx="1.2"/><rect x="4" y="14" width="6" height="6" rx="1.2"/><rect x="14" y="14" width="6" height="6" rx="1.2"/></svg>';
        buttons.push(createButton("搜索全部功能", more, showCenter));
        items.replaceChildren(...buttons);
        if (vertical) items.scrollTop = scroll;
        else items.scrollLeft = scroll;
        weights = [];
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
      buttons.forEach((button, index) => {
        if ((weights[index] ?? 0) !== 0) {
          weights[index] = 0;
          button.style.setProperty("--dock-weight", "0");
        }
      });
      targets = [];
      root.dataset.parked = "true";
    },
  };
}

window.launcherDock = { create: createDock };
