/* global document, window */

// 原生坐标是虚拟桌面上的物理像素。屏幕相互位置用同一比例缩小，
// 仅在换算感应长度和距离时使用各自的缩放率，避免高 DPI 副屏错位。
window.createLauncherDisplayMap = function ({ preview, edit, flush }) {
  const map = document.getElementById("dock-display-map");
  const plane = document.getElementById("dock-display-plane");
  const label = document.getElementById("dock-display-label");
  const range = document.getElementById("dock-range-label");
  const hint = document.getElementById("dock-display-hint");
  const note = document.getElementById("dock-display-note");
  const cue = preview.querySelector(".dock-preview-cue");
  const sides = { top: "顶部", bottom: "底部", left: "左侧", right: "右侧" };
  const percentage = (n, total) => (100 * n) / total + "%";
  let screens = [];
  let signature;
  let current;
  let edge;
  let pointer;
  let grabOffset = 0;

  function setDisplays({ edgeDisplays, edgeArea }) {
    let list = edgeDisplays;
    if (!list?.length) {
      if (screens.length && !edgeArea) return;
      const width = edgeArea?.width || window.screen.availWidth || 1536;
      const height = edgeArea?.height || window.screen.availHeight || 816;
      list = [
        {
          id: "auto",
          primary: true,
          x: 0,
          y: 0,
          width,
          height,
          workX: 0,
          workY: 0,
          workWidth: width,
          workHeight: height,
          scale: 1,
        },
      ];
    }
    const key = JSON.stringify(list);
    if (key === signature) return;
    signature = key;
    const left = Math.min(...list.map((d) => d.x));
    const top = Math.min(...list.map((d) => d.y));
    const width = Math.max(...list.map((d) => d.x + d.width)) - left;
    const height = Math.max(...list.map((d) => d.y + d.height)) - top;
    plane.style.setProperty("--desktop-ratio", String(width / height));
    map.toggleAttribute("data-multi", list.length > 1);
    let secondary = 0;
    screens = list.map((d) => {
      const name = d.primary
        ? "主屏"
        : list.length === 2
          ? "副屏"
          : "副屏 " + ++secondary;
      const frame = document.createElement("div");
      frame.className = "dock-display";
      Object.assign(frame.style, {
        left: percentage(d.x - left, width),
        top: percentage(d.y - top, height),
        width: percentage(d.width, width),
        height: percentage(d.height, height),
      });
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.monitor = d.id;
      button.textContent = name;
      button.title =
        name +
        " · " +
        d.width +
        " × " +
        d.height +
        " · " +
        Math.round(d.scale * 100) +
        "%";
      button.setAttribute("aria-label", button.title);
      button.addEventListener("click", () => {
        if (button !== current.button)
          edit({ monitor: d.primary ? "auto" : d.id });
      });
      frame.append(button);
      return { ...d, name, frame, button };
    });
    plane.replaceChildren(...screens.map((d) => d.frame));
    if (edge) render(edge);
  }
  setDisplays({});
  document
    .getElementById("dock-use-primary")
    .addEventListener("click", () => edit({ monitor: "auto" }));

  // 与原生 spec_for 的取整顺序一致，停靠在任务栏上方时也能标对端点。
  function axis(d) {
    return edge.side === "left" || edge.side === "right"
      ? { vertical: true, size: d.workHeight, offset: d.workY - d.y }
      : { vertical: false, size: d.workWidth, offset: d.workX - d.x };
  }
  function span(d) {
    const size = axis(d).size;
    return Math.min(size, Math.max(1, Math.round(edge.length * d.scale)));
  }
  function clampPosition(d, value) {
    const half = (50 * span(d)) / axis(d).size;
    return Math.min(100 - half, Math.max(half, value));
  }

  function render(draft) {
    edge = draft;
    const selected = screens.find((d) => d.id === edge.monitor);
    const d = selected ?? screens.find((d) => d.primary) ?? screens[0];
    const isMissing = Boolean(
      edge.monitor && edge.monitor !== "auto" && !selected && d.id !== "auto",
    );
    note.hidden = !isMissing;
    hint.hidden = isMissing;
    if (d !== current) {
      current = d;
      for (const display of screens) {
        display.button.setAttribute("aria-pressed", String(display === d));
        display.button.tabIndex = screens.length > 1 ? 0 : -1;
      }
      d.frame.append(preview);
      Object.assign(preview.style, {
        left: percentage(d.workX - d.x, d.width),
        top: percentage(d.workY - d.y, d.height),
        width: percentage(d.workWidth, d.width),
        height: percentage(d.workHeight, d.height),
      });
      hint.textContent =
        screens.length > 1
          ? "点选屏幕，拖动亮条定位。屏幕边缘会同步高亮。"
          : "拖动预览调整位置，屏幕边缘会同步高亮。";
    }
    const { vertical, size, offset } = axis(d);
    const length = span(d);
    const start = Math.max(
      0,
      Math.min(
        size - length,
        Math.round((size * edge.position) / 100 - length / 2),
      ),
    );
    preview.style.setProperty("--preview-span", percentage(length, size));
    preview.style.setProperty(
      "--preview-position",
      percentage(start + length / 2, size),
    );
    label.textContent = d.name + " · " + sides[edge.side];
    const distance = (px) => Math.round((offset + px) / d.scale);
    range.textContent =
      (vertical ? "距顶部 " : "距左侧 ") +
      distance(start) +
      "–" +
      distance(start + length) +
      " px";
    return {
      width: Math.floor(d.workWidth / d.scale),
      height: Math.floor(d.workHeight / d.scale),
    };
  }

  // 点击另一块屏幕只切换目标；从当前屏拖出则可直接跨屏定位。
  function move(event) {
    const x = event.clientX;
    const y = event.clientY;
    const target =
      screens.find((d) => {
        const box = d.frame.getBoundingClientRect();
        return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
      }) ?? current;
    const box = target.frame.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const { vertical, size, offset } = axis(target);
    const physical = vertical
      ? ((y - box.top) * target.height) / box.height
      : ((x - box.left) * target.width) / box.width;
    const center = physical - offset - grabOffset * span(target);
    const position = clampPosition(
      target,
      Math.round((1000 * center) / size) / 10,
    );
    if (target !== current)
      edit({ monitor: target.primary ? "auto" : target.id, position });
    else if (position !== edge.position) edit({ position });
  }
  map.addEventListener("pointerdown", (event) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !current.frame.contains(event.target)
    )
      return;
    pointer = event.pointerId;
    map.setPointerCapture(pointer);
    // 按住亮条靠近端点的位置拖动时保持抓取点，避免按下一刻跳到中心。
    if (event.target === cue) {
      const rect = cue.getBoundingClientRect();
      grabOffset =
        (axis(current).vertical
          ? (event.clientY - rect.top) / rect.height
          : (event.clientX - rect.left) / rect.width) - 0.5;
      return;
    }
    grabOffset = 0;
    move(event);
  });
  map.addEventListener("pointermove", (event) => {
    if (pointer === event.pointerId) move(event);
  });
  map.addEventListener("lostpointercapture", (event) => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    void flush();
  });
  cue.addEventListener("keydown", (event) => {
    const step = axis(current).vertical
      ? { ArrowUp: -1, ArrowDown: 1 }
      : { ArrowLeft: -1, ArrowRight: 1 };
    if (!step[event.key]) return;
    event.preventDefault();
    const center = clampPosition(current, edge.position);
    const position = clampPosition(current, center + step[event.key]);
    if (position !== center) edit({ position }, 120);
  });
  return {
    setDisplays,
    render,
    get isDragging() {
      return pointer !== undefined;
    },
  };
};
