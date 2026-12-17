/* global $, sheet, state, pictureObserver, document, Image, XMLSerializer, IntersectionObserver, requestAnimationFrame */
// 当前页保留可增量更新的现场，其他页只在可见区附近排版。以页按钮为键，
// 重排、切换文稿和撤销时不依赖可能复用的页码或版本号。
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由 editor.html 的 renderThumbnails 调用。
const thumbnails = (() => {
  const mounted = new Set();
  const cache = new Map();
  const pending = new Set();
  const tick = () => new Promise(requestAnimationFrame);
  let busy = false;
  let css;
  function detach(button) {
    const node = button.querySelector(":scope > .sheet, :scope > canvas");
    if (!node) return;
    for (const img of node.querySelectorAll("img"))
      pictureObserver.unobserve(img);
    node.remove();
    return node;
  }

  // 复用已排好版的页面和绘图样式，不再实现一套图文排版。图片和画布须内嵌，
  // SVG 图片文档无法访问外部 blob；不能完整快照时保留可见区的原始预览。
  async function bitmap(preview) {
    const { width, height } = state.deck;
    const copy = preview.cloneNode(true);
    const canvas = document.createElement("canvas");
    // 缩略栏最宽 288 CSS 像素，按屏幕密度留足像素，不随分隔线逐帧重新分配位图。
    const pixels = Math.min(512, Math.ceil(288 * globalThis.devicePixelRatio));
    const factor = Math.min(pixels / width, 512 / height);
    canvas.width = Math.max(1, Math.round(width * factor));
    canvas.height = Math.max(1, Math.round(height * factor));
    const media = preview.querySelectorAll("img,canvas");
    const clones = copy.querySelectorAll("img,canvas");
    for (const [i, source] of media.entries()) {
      if (source.tagName === "IMG" && !source.naturalWidth) {
        // 图片可能还在等可见性回调。不要让某一页的慢图堵住其他页。
        source.addEventListener(
          "load",
          () => {
            const button = preview.parentNode;
            if (
              !mounted.has(button) ||
              button.getAttribute("aria-current") === "true"
            )
              return;
            pending.add(button);
            void flush();
          },
          { once: true },
        );
        return;
      }
      const image = document.createElement("img");
      image.className = source.className;
      image.style.cssText = source.style.cssText;
      const tile = document.createElement("canvas");
      const w = source.naturalWidth || source.width;
      const h = source.naturalHeight || source.height;
      if (!w || !h) return;
      const scale = Math.min(1, 512 / w, 512 / h);
      tile.width = Math.max(1, Math.round(w * scale));
      tile.height = Math.max(1, Math.round(h * scale));
      tile.getContext("2d").drawImage(source, 0, 0, tile.width, tile.height);
      image.src = tile.toDataURL();
      clones[i].replaceWith(image);
    }
    const markup = new XMLSerializer().serializeToString(copy);
    if (markup.includes("blob:")) return;
    css ??= Array.from(document.styleSheets[0].cssRules)
      .filter((rule) =>
        /^(?:\*|:root$|\[data-text-overflow|\.(?:sheet|shape|picture|slide-background|connector|chart|template-scene|object-group|grouped-table|table-cell|table-border|rich-label|text-outline|media-preview|unavailable-object))/.test(
          rule.selectorText,
        ),
      )
      .map((rule) => rule.cssText)
      .join("\n");
    const style = document.createElement("style");
    style.textContent = css;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
      <foreignObject width="${width}" height="${height}"><div xmlns="http://www.w3.org/1999/xhtml" style="font:14px Segoe UI,Microsoft YaHei,sans-serif">
      ${new XMLSerializer().serializeToString(style)}${markup}</div></foreignObject></svg>`;
    const image = new Image();
    image.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      await image.decode();
      canvas.getContext("2d").drawImage(image, 0, 0);
      return canvas;
    } finally {
      URL.revokeObjectURL(image.src);
    }
  }

  // 每帧只启动一个快照。等待字体和图文排版完成后再次核对节点，避免旧结果覆盖新编辑。
  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (pending.size) {
        await tick();
        const [button] = pending;
        if (!button) break;
        pending.delete(button);
        const preview = button.querySelector(":scope > .sheet");
        if (!preview) continue;
        // 新进入视口的页已经过上面的帧调度。仅等待字体时需要再等一次排版。
        if (document.fonts.status === "loading") {
          await document.fonts.ready;
          await tick();
        }
        if (preview.parentNode !== button) continue;
        const canvas = await bitmap(preview).catch(() => null);
        if (!canvas || !button.isConnected || preview.parentNode !== button)
          continue;
        detach(button);
        button.prepend(canvas);
      }
    } finally {
      busy = false;
    }
  }
  function mount(button) {
    const active = button.getAttribute("aria-current") === "true";
    const saved = cache.get(button);
    if (saved && !active) {
      cache.delete(button);
      button.prepend(saved);
      return;
    }
    if (!button.querySelector(":scope > .sheet")) {
      button.prepend(
        sheet(state.deck.slides[Number(button.dataset.page)], false),
      );
    }
    if (!active) {
      pending.add(button);
      void flush();
    }
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) continue;
        if (isIntersecting) {
          mounted.add(target);
          mount(target);
        } else {
          mounted.delete(target);
          pending.delete(target);
          // 在屏位图由按钮持有，只有离屏后才占用缓存。窄栏来回拖动时，
          // 新进视口的页不能把仍在屏上的旧页挤出缓存，导致下一轮重新栅格化。
          const tile = detach(target);
          if (tile?.tagName === "CANVAS") {
            cache.set(target, tile);
            if (cache.size > 32) cache.delete(cache.keys().next().value);
          }
        }
      }
    },
    { root: $("slideList"), rootMargin: "120px 0px" },
  );
  return {
    observe: (button) => observer.observe(button),
    has: (button) => mounted.has(button) || cache.has(button),
    refresh(button) {
      cache.delete(button);
      pending.delete(button);
      detach(button);
      if (mounted.has(button)) mount(button);
    },
    reset() {
      observer.disconnect();
      for (const button of mounted) detach(button);
      mounted.clear();
      pending.clear();
      cache.clear();
    },
  };
})();
