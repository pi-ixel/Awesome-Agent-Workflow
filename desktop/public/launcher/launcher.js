/* global document, window */
const $ = (id) => document.getElementById(id);
const query = $("query");
let entries = [];
let selected = 0;
let buttons = [];
let expanded = false;
let showAll = false;
let refreshing = 0;
let busy = false;
// 设置页与快捷键草稿要跨"隐藏 → 再唤起"存活：失焦隐藏是这个小窗的常态，
// 之前每次唤起都 settings(false) 并把输入框重置回已保存值，用户正在改的
// 快捷键就这样被吞掉了。
let settingsOpen = false;
let acceleratorDirty = false;
const surfaces = {
  center: { focusSearch: true },
  edge: { focusSearch: false },
};
let surface = surfaces.center;
let mainTheme = "dark";
let edgeMode = false;
let committedEdge = normalizeEdge({});
let draftEdge = { ...committedEdge };
let edgeArea;
let pendingGeometry = {};
let pendingSaveEdge = null;
let isPositioning = false;
let edgeSaveInFlight = null;
let rangeTimer;

const openTimeoutMs = 6000;
const icons = {
  workflow:
    '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/><path d="M6.5 10v5a3 3 0 0 0 3 3H14M14 6h4v4"/>',
  library:
    '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 12h18M8 11v3m8-3v3"/>',
  tool: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/>',
};
function status(text) {
  $("message").hidden = !text;
  $("message").textContent = text?.replace(
    /^Error invoking remote method '[^']+': Error: /,
    "",
  );
}
function choose(index) {
  selected = index;
  buttons.forEach((button, at) =>
    button.setAttribute("aria-current", String(at === index)),
  );
}
function markBusy(id, isBusy) {
  const candidates =
    surface === surfaces.edge
      ? $("dock").querySelectorAll(".dock-button[data-id]")
      : buttons;
  const button = id && [...candidates].find((item) => item.dataset.id === id);
  if (!button) return;
  if (isBusy) button.dataset.busy = "true";
  else delete button.dataset.busy;
  button.setAttribute("aria-busy", String(isBusy));
}
async function open(id) {
  if (busy) return;
  busy = true;
  markBusy(id, true);
  // 打开大工具时 IPC 会一直等宿主回话；超时兜底是为了让"看起来卡死"变成一句话。
  const timer = setTimeout(() => {
    busy = false;
    markBusy(id, false);
    status("打开超时，请重试。");
  }, openTimeoutMs);
  try {
    await window.launcher.open(id);
  } catch (error) {
    status(error.message);
  } finally {
    clearTimeout(timer);
    busy = false;
    markBusy(id, false);
  }
}
function tile(entry) {
  const li = document.createElement("li");
  const button = document.createElement("button");
  button.className = "item";
  button.title = entry.description;
  button.dataset.id = entry.id;
  const label = document.createElement("span");
  label.className = "item-label";
  label.textContent = entry.name;
  button.append(entryMark(entry), label);
  button.addEventListener("click", () => void open(entry.id));
  button.addEventListener("focus", () => choose(buttons.indexOf(button)));
  const pin = document.createElement("button");
  pin.className = "pin";
  pin.textContent = entry.pinned ? "★" : "☆";
  pin.setAttribute(
    "aria-label",
    `${entry.pinned ? "取消固定" : "固定"} ${entry.name}`,
  );
  pin.setAttribute("aria-pressed", String(entry.pinned));
  pin.title = entry.pinned ? "取消固定" : "固定到启动器";
  pin.addEventListener("click", async () => {
    try {
      await window.launcher.pin(entry.id, !entry.pinned);
      await refresh(false);
    } catch (error) {
      status(error.message);
    }
  });
  li.append(button, pin);
  return li;
}
function entryMark(entry) {
  const icon = document.createElement("span");
  icon.className = "item-mark";
  icon.dataset.icon = entry.icon;
  // 色板由 registry 按工具 id 算好下发，页面不再自己哈希——否则会和主窗算出两套颜色。
  if (entry.tone !== undefined) icon.dataset.tone = String(entry.tone);
  icon.setAttribute("aria-hidden", "true");
  if (entry.icon === "tool" && entry.glyph) {
    const glyph = document.createElement("span");
    glyph.className = "item-glyph";
    glyph.textContent = entry.glyph;
    icon.append(glyph);
  } else
    icon.innerHTML = `<svg viewBox="0 0 24 24">${icons[entry.icon] ?? icons.tool}</svg>`;
  return icon;
}
const dock = window.launcherDock.create({
  root: $("dock"),
  items: $("dock-items"),
  caption: $("dock-caption"),
  makeIcon: entryMark,
  open,
  showCenter: () =>
    window.launcher.showCenter().catch((error) => status(error.message)),
  openSettings: () =>
    window.launcher.showCenter(true).catch((error) => status(error.message)),
  sorting: (active) =>
    window.launcher.sorting(active).catch((error) => status(error.message)),
  saveOrder: async (ids, pinnedCount) => {
    const current = entries;
    await window.launcher.saveOrder(ids, pinnedCount);
    const byId = new Map(current.map((entry) => [entry.id, entry]));
    ids.forEach((id, index) => {
      const entry = byId.get(id);
      if (!entry) return;
      entry.pinned = index < pinnedCount;
      entry.pinOrder = entry.pinned ? index : -1;
      entry.dockOrder = index;
    });
  },
  hide: () => window.launcher.hide(),
});

// 屏蔽非可编辑输入框区域的原生浏览器右键菜单，防止桌面启动器弹出“刷新/打印”。
document.addEventListener("contextmenu", (event) => {
  if (event.target?.closest?.("input:not([readonly])")) return;
  event.preventDefault();
});

const rowHeight = 90;
const labelHeight = 26; // .section-label 高 + 下边距
function gridColumns() {
  const columns = window
    .getComputedStyle($("results"))
    .gridTemplateColumns.split(" ")
    .filter(Boolean).length;
  return Math.max(1, columns);
}
/** 最近使用显示几行：由窗口实际高度决定，1–3 行。 */
function visibleRows(columns, pinnedCount) {
  const height = $("content").clientHeight;
  if (!height) return 1; // 首帧或测试环境没有布局信息时退回单行
  const pinnedRows = pinnedCount ? Math.ceil(pinnedCount / columns) : 0;
  const reserved = labelHeight * 2 + pinnedRows * rowHeight + 16;
  return Math.max(1, Math.min(3, Math.floor((height - reserved) / rowHeight)));
}
function gridSize(value) {
  return Math.min(8, Math.max(1, Math.round(value)));
}

function normalizeEdge(edge) {
  const opacity = Number(edge.opacity ?? 88);
  const hasGrid = Number.isInteger(edge.columns) && Number.isInteger(edge.rows);
  return {
    enabled: edge.enabled === true,
    side: edge.side ?? "right",
    monitor: edge.monitor === "auto" ? undefined : edge.monitor,
    position: edge.position ?? 50,
    length: Math.max(64, edge.length ?? 160),
    showNames: edge.showNames === true,
    ...(hasGrid
      ? { columns: gridSize(edge.columns), rows: gridSize(edge.rows) }
      : {}),
    opacity: Number.isFinite(opacity)
      ? Math.max(20, Math.min(100, Math.round(opacity)))
      : 88,
  };
}

const surfaceForm = $("surface-form");
const edgeOption = surfaceForm.querySelector('input[value="edge"]');
const opacityInput = $("dock-opacity");
const showNamesInput = $("dock-show-names");
const lengthInput = $("dock-length");
const columnInput = $("dock-columns");
const rowInput = $("dock-rows");
const sideButtons = $("dock-side").querySelectorAll("button");
const previewScreen = $("dock-preview-screen");
const displayMap = window.createLauncherDisplayMap({
  preview: previewScreen,
  edit: editGeometry,
  flush: flushEdgeSave,
});
const isVertical = () =>
  draftEdge.side === "left" || draftEdge.side === "right";

// 手动排过的工具保持原位，新装工具排在后面。未排序时沿用最近使用顺序。
function dockEntries() {
  const rank = (item) => (item.dockOrder >= 0 ? item.dockOrder : Infinity);
  return [...entries].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    if (a.pinned) return (a.pinOrder ?? 0) - (b.pinOrder ?? 0);
    return rank(a) - rank(b) || (b.recent ?? 0) - (a.recent ?? 0);
  });
}

let previewEntries;
function renderPreviewIcons() {
  const bar = $("dock-preview-bar");
  const grid = window.launcherDock.grid(draftEdge);
  // 与宿主一致，按目标屏幕工作区扣除感应条厚度、边距和顶栏。
  const { columns, rows } = window.launcherDock.fitGrid(
    grid,
    entries.length,
    edgeArea.width - 24 - (isVertical() ? 5 : 0),
    edgeArea.height - 70 - (isVertical() ? 0 : 5),
    draftEdge.showNames,
  );
  bar.style.setProperty("--preview-columns", String(columns));
  bar.style.setProperty("--preview-rows", String(rows));
  // 拖动感应条和滑块时只改样式，不重复排序和创建工具图标。
  const count = Math.min(columns * rows, entries.length);
  if (previewEntries === entries && bar.childElementCount === count) return;
  previewEntries = entries;
  bar.replaceChildren(
    ...dockEntries()
      .slice(0, count)
      .map((entry) => {
        const item = document.createElement("span");
        const name = document.createElement("span");
        name.className = "preview-tool-name";
        name.textContent = entry.name;
        item.append(entryMark(entry), name);
        return item;
      }),
  );
}

function render() {
  if (surface === surfaces.edge) {
    dock.setStyle({ ...committedEdge, theme: mainTheme });
    dock.render(dockEntries(), committedEdge.side);
    return;
  }
  const term = query.value.trim().toLowerCase();
  const searching = Boolean(term) || showAll;
  const matches = entries.filter((entry) =>
    `${entry.name} ${entry.keywords.join(" ")}`.toLowerCase().includes(term),
  );
  const recent = matches.filter((entry) => entry.recent > 0);
  const columns = gridColumns();
  const pinnedEntries = searching
    ? []
    : entries
        .filter((entry) => entry.pinned)
        .sort((a, b) => a.pinOrder - b.pinOrder);
  const capacity = columns * visibleRows(columns, pinnedEntries.length);
  const shown = searching
    ? matches
    : expanded
      ? recent
      : recent.slice(0, capacity);
  $("caption").textContent = term
    ? `搜索结果 · ${matches.length}`
    : showAll
      ? `全部功能 · ${matches.length}`
      : "最近使用";
  $("results").setAttribute("aria-label", $("caption").textContent);
  $("results").replaceChildren(...shown.map(tile));
  $("expand").hidden = searching || recent.length <= capacity;
  $("expand").textContent = expanded
    ? "收起最近"
    : `查看全部最近 (${recent.length})`;
  $("pinned-section").hidden = searching;
  $("pinned").replaceChildren(...pinnedEntries.map(tile));
  $("pin-empty").hidden = entries.some((entry) => entry.pinned);
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = searching
    ? "没有找到匹配的功能，试试其他关键词。"
    : "从已固定或全部功能打开，最近使用会出现在这里。";
  buttons = [...document.querySelectorAll(".item")];
  choose(0);
}

const shortcutHint = "点击输入框后按组合键，需包含 Ctrl、Alt 或 Shift。";
let savedShortcut = "Alt+Space";
let shortcutReady = true;
function hint(text) {
  if (text) {
    $("shortcut-hint").textContent = text;
    return;
  }
  $("shortcut-hint").textContent = shortcutReady
    ? shortcutHint
    : "当前快捷键被其他程序占用，请点击输入框按下新的组合键并保存。";
}
const modifierKeys = new Set(["Alt", "AltGraph", "Control", "Shift", "Meta"]);
const editingKeys = {
  A: "全选",
  C: "复制",
  V: "粘贴",
  X: "剪切",
  Z: "撤销",
  Y: "重做",
  S: "保存",
  F: "查找",
  P: "打印",
  W: "关闭窗口",
  N: "新建",
  T: "新标签页",
};
function conflictHint(value) {
  const parts = value.split("+");
  const key = parts.pop();
  if (parts.length !== 1 || parts[0] !== "Control") return "";
  const action = editingKeys[key];
  if (!action) return "";
  return `${value.replace("Control", "Ctrl")} 在大多数应用里是「${action}」；设为全局唤起键后，那些地方会变成打开 AAW。想避开就再加一个 Shift 或 Alt。`;
}
function acceleratorKey(code, key) {
  if (code === "Space") return "Space";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (code && code !== "Unidentified") return "";
  if (key === " ") return "Space";
  if (/^(?:[a-zA-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(key))
    return key.toUpperCase();
  return "";
}
function shortcutFromEvent(event) {
  const key = acceleratorKey(event.code, event.key);
  if (!key)
    return { error: "这个键不能作为主键，请用字母、数字、空格或 F1–F24。" };
  const modifiers = [
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Command",
  ].filter(Boolean);
  if (!modifiers.length)
    return { error: "需要至少一个修饰键：Ctrl、Alt 或 Shift。" };
  return { value: [...modifiers, key].join("+") };
}
function validShortcut(value) {
  const parts = String(value)
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return false;
  const key = parts.pop();
  return (
    parts.every((part) =>
      /^(ctrl|control|alt|shift|command|cmd|commandorcontrol)$/i.test(part),
    ) && /^(space|f(?:[1-9]|1[0-9]|2[0-4])|[a-z0-9])$/i.test(key)
  );
}
function shortcutState(result) {
  savedShortcut = result.shortcut;
  shortcutReady = Boolean(result.shortcutReady);
  $("shortcut").hidden = edgeMode;
  $("shortcut").textContent = result.shortcutReady
    ? result.shortcut.replace("Control", "Ctrl").replaceAll("+", " + ")
    : "快捷键被占用 · 点击设置";
  if (!acceleratorDirty) {
    $("accelerator").value = result.shortcut;
    if (settingsOpen) hint("");
  }
}
function applySurface(kind) {
  const next = kind === "edge" ? "edge" : "center";
  if (
    surface === surfaces[next] &&
    document.documentElement.dataset.surface === next
  )
    return;
  surface = surfaces[next];
  document.documentElement.dataset.surface = next;
  $("dock").hidden = next !== "edge";
  if (!surface.focusSearch && settingsOpen) settings(false, false);
}
let isPreviewFocused = true;
let previewFrame;
let lastPreview;
// 预览只在设置可见时点亮真实感应条。每帧最多更新一次，不需要等待偏好写盘。
function updateLivePreview() {
  if (!window.launcher.previewEdge) return;
  const isVisible =
    isPreviewFocused &&
    settingsOpen &&
    surface === surfaces.center &&
    committedEdge.enabled &&
    !$("dock-location").hidden;
  if (!isVisible) {
    if (previewFrame !== undefined) window.cancelAnimationFrame(previewFrame);
    previewFrame = undefined;
    if (lastPreview !== undefined) {
      lastPreview = undefined;
      void window.launcher.previewEdge(null).catch(() => {});
    }
    return;
  }
  if (previewFrame !== undefined) return;
  previewFrame = window.requestAnimationFrame(() => {
    previewFrame = undefined;
    const key = JSON.stringify(draftEdge);
    if (lastPreview === key) return;
    lastPreview = key;
    void window.launcher.previewEdge({ ...draftEdge }).catch(() => {
      if (lastPreview === key) lastPreview = undefined;
    });
  });
}
function updateDockSettings() {
  const edgeSelected = !surfaceForm.hidden && edgeOption.checked;
  $("dock-location").disabled = !edgeSelected;
  $("dock-location").hidden = !edgeSelected;
  $("test-edge-now").hidden = !edgeSelected;
  $("keyboard-settings").hidden = edgeSelected;
  const percent = opacityInput.value + "%";
  $("dock-opacity-value").textContent = percent;
  opacityInput.setAttribute("aria-valuetext", percent);
  previewScreen.style.setProperty("--dock-alpha", percent);
  previewScreen.dataset.side = draftEdge.side;
  previewScreen.dataset.showNames = String(showNamesInput.checked);
  for (const button of sideButtons) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.side === draftEdge.side),
    );
  }
  edgeArea = displayMap.render(draftEdge);
  const axis = isVertical() ? edgeArea.height : edgeArea.width;
  lengthInput.max = String(Math.max(64, Math.round(axis)));
  lengthInput.value = String(Math.round(draftEdge.length));
  const length = lengthInput.value + " px";
  $("dock-length-value").textContent = length;
  lengthInput.setAttribute("aria-valuetext", length);
  const grid = window.launcherDock.grid(draftEdge);
  columnInput.value = String(grid.columns);
  rowInput.value = String(grid.rows);
  $("dock-grid-reset").setAttribute("aria-pressed", String(!draftEdge.columns));
  for (const input of [columnInput, rowInput]) {
    input.previousElementSibling.disabled = input.value === input.min;
    input.parentElement.lastElementChild.disabled = input.value === input.max;
  }
  if (settingsOpen && edgeSelected) renderPreviewIcons();
  updateLivePreview();
}

function applyEdgePreference(preference) {
  draftEdge = { ...preference };
  surfaceForm.querySelector(
    preference.enabled ? 'input[value="edge"]' : 'input[value="keyboard"]',
  ).checked = true;
  opacityInput.value = String(preference.opacity);
  showNamesInput.checked = preference.showNames;
  updateDockSettings();
}

function surfaceStatus(text, tone = "muted") {
  const node = $("surface-status");
  node.hidden = !text;
  node.dataset.tone = tone;
  node.textContent = text;
}
function flushEdgeSave() {
  isPositioning = false;
  if (rangeTimer !== undefined) {
    window.clearTimeout(rangeTimer);
    rangeTimer = undefined;
  }
  if (edgeSaveInFlight) return edgeSaveInFlight;
  if (!pendingSaveEdge) return Promise.resolve(true);
  edgeSaveInFlight = saveEdgeDrafts();
  return edgeSaveInFlight;
}
async function saveEdgeDrafts() {
  try {
    while (pendingSaveEdge && !isPositioning && rangeTimer === undefined) {
      const payload = pendingSaveEdge;
      pendingSaveEdge = null;
      const geometry = pendingGeometry;
      pendingGeometry = {};
      try {
        // 原生贴边条可以独立拖动，单纯修改网格或外观时不回写预览中的旧位置。
        const result = Object.keys(geometry).length
          ? await window.launcher.configureEdge(payload, geometry)
          : await window.launcher.configureEdge(payload);
        if (result) displayMap.setDisplays(result);
        committedEdge = normalizeEdge(result?.edge ?? payload);
        // 仅当用户在等待 IPC 期间没有继续操作更新的选项时，才落地确认态，避免旧回包倒覆盖新选择。
        if (!pendingSaveEdge && rangeTimer === undefined) {
          edgeMode = committedEdge.enabled;
          if (result?.shortcut) shortcutState(result);
          else $("shortcut").hidden = edgeMode;
          applyEdgePreference(committedEdge);
          surfaceStatus("已自动保存", "ok");
        }
      } catch (error) {
        if (pendingSaveEdge) {
          pendingGeometry = { ...geometry, ...pendingGeometry };
          continue;
        }
        edgeMode = committedEdge.enabled;
        $("shortcut").hidden = edgeMode;
        applyEdgePreference(committedEdge);
        surfaceStatus(error.message, "error");
        return false;
      }
    }
    return true;
  } finally {
    edgeSaveInFlight = null;
  }
}
function scheduleEdgeSave(debounceMs = 0) {
  draftEdge.enabled = edgeOption.checked;
  draftEdge.showNames = showNamesInput.checked;
  draftEdge.opacity = opacityInput.valueAsNumber;
  edgeMode = draftEdge.enabled;
  $("shortcut").hidden = edgeMode;
  updateDockSettings();
  pendingSaveEdge = { ...draftEdge };
  window.clearTimeout(rangeTimer);
  rangeTimer = undefined;
  if (isPositioning) {
    surfaceStatus("松手后自动保存");
    return Promise.resolve();
  }
  if (debounceMs > 0) {
    surfaceStatus("松手后自动保存");
    rangeTimer = window.setTimeout(() => {
      rangeTimer = undefined;
      void flushEdgeSave();
    }, debounceMs);
    return Promise.resolve();
  }
  surfaceStatus("正在应用…", "muted");
  return flushEdgeSave();
}

function editGeometry(change, delay = 0) {
  Object.assign(draftEdge, change);
  Object.assign(pendingGeometry, change);
  isPositioning = displayMap.isDragging;
  void scheduleEdgeSave(delay);
}
for (const button of sideButtons) {
  button.addEventListener("click", () => {
    if (draftEdge.side !== button.dataset.side)
      editGeometry({ side: button.dataset.side });
  });
}

function setGridDimension(input, value, delay = 0) {
  const field = input === columnInput ? "columns" : "rows";
  const grid = window.launcherDock.grid(draftEdge);
  if (!Number.isFinite(value)) {
    input.value = String(grid[field]);
    return;
  }
  const size = gridSize(value);
  if (draftEdge[field] === size) {
    input.value = String(size);
    if (!delay) void flushEdgeSave();
    return;
  }
  Object.assign(draftEdge, grid, { [field]: size });
  void scheduleEdgeSave(delay);
}
// 在失焦之前就把有效输入并入草稿，避免上一次保存的回包覆盖新数字。
for (const input of [columnInput, rowInput]) {
  input.addEventListener("input", () => {
    if (input.validity.valid && input.value !== "")
      setGridDimension(input, input.valueAsNumber, 120);
  });
}
for (const button of surfaceForm.querySelectorAll("[data-step]")) {
  button.addEventListener("click", () => {
    const input = button.parentElement.querySelector("input");
    setGridDimension(input, input.valueAsNumber + Number(button.dataset.step));
  });
}
$("dock-grid-reset").addEventListener("click", () => {
  delete draftEdge.columns;
  delete draftEdge.rows;
  void scheduleEdgeSave();
});

surfaceForm.addEventListener("change", (event) => {
  const input = event.target;
  if (input === columnInput || input === rowInput)
    setGridDimension(input, input.valueAsNumber);
  else if (input === lengthInput && draftEdge.length !== input.valueAsNumber)
    editGeometry({ length: input.valueAsNumber });
  else if (
    input === lengthInput ||
    (input === opacityInput && draftEdge.opacity === input.valueAsNumber)
  )
    void flushEdgeSave();
  else void scheduleEdgeSave();
});
lengthInput.addEventListener("input", () =>
  editGeometry({ length: lengthInput.valueAsNumber }, 120),
);
opacityInput.addEventListener("input", () => void scheduleEdgeSave(120));
surfaceForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void scheduleEdgeSave(0);
});
$("test-edge-now").addEventListener("click", async () => {
  if (await flushEdgeSave()) {
    isPreviewFocused = false;
    updateLivePreview();
    await window.launcher.hide();
  }
});
window.addEventListener("blur", () => {
  isPreviewFocused = false;
  updateLivePreview();
  void flushEdgeSave();
});
window.addEventListener("focus", () => {
  isPreviewFocused = true;
  updateLivePreview();
});
window.launcher.onEdgeDisplays?.((data) => {
  displayMap.setDisplays(data);
  // 热插拔不修改保存的目标，真实拖动完成时再同步宿主保存的位置。
  if (data.edge && !edgeSaveInFlight && !pendingSaveEdge) {
    committedEdge = normalizeEdge(data.edge);
    applyEdgePreference(committedEdge);
  } else updateDockSettings();
});

function applyEntriesResult(result, reset = true) {
  if (result.theme === "warm" || result.theme === "dark") {
    mainTheme = result.theme;
    document.documentElement.dataset.theme = result.theme;
  }
  applySurface(result.surface);
  entries = result.entries;
  displayMap.setDisplays(result);
  surfaceForm.hidden = !result.edgeSupported;
  const editingEdge =
    edgeSaveInFlight || pendingSaveEdge !== null || rangeTimer !== undefined;
  if (result.edge && !editingEdge) {
    committedEdge = normalizeEdge(result.edge);
    edgeMode = committedEdge.enabled;
    applyEdgePreference(committedEdge);
  } else {
    updateDockSettings();
  }
  shortcutState(result);
  if (reset) {
    query.value = "";
    showAll = false;
    expanded = false;
    status("");
  }
  // 贴边栏的搜索按钮要直接回到搜索框，不能恢复上次右键打开的设置页。
  if (
    reset &&
    surface === surfaces.center &&
    edgeMode &&
    result.openSettings === false &&
    settingsOpen
  ) {
    settings(false, false);
  }
  render();
  if (reset && surface === surfaces.edge && !result.parked) dock.enter();
  if (
    reset &&
    result.openSettings &&
    surface === surfaces.center &&
    !settingsOpen
  ) {
    settings(true);
    return;
  }
  if (settingsOpen) {
    if (document.activeElement === $("accelerator")) $("accelerator").blur();
  } else if (reset && surface.focusSearch) query.focus();
}

async function refresh(reset = true, injectedResult) {
  const generation = ++refreshing;
  if (injectedResult && typeof injectedResult === "object") {
    applyEntriesResult(injectedResult, reset);
    return;
  }
  try {
    const result = await window.launcher.entries();
    if (generation !== refreshing) return;
    applyEntriesResult(result, reset);
  } catch (error) {
    status(error.message);
  }
}
function settings(visible, restoreFocus = true) {
  if (!visible) void flushEdgeSave();
  settingsOpen = visible;
  $("settings").hidden = !visible;
  $("settings-heading").hidden = !visible;
  $("settings-open").hidden = visible;
  query.closest(".search").hidden = visible;
  $("content").hidden = visible;
  if (visible) {
    if (!acceleratorDirty) $("accelerator").value = savedShortcut;
    hint("");
    updateDockSettings();
    $("settings-close").focus();
  } else {
    updateLivePreview();
    setShortcutCapture(false);
    if (restoreFocus) query.focus();
  }
}
function setShortcutCapture(active) {
  try {
    const result = window.launcher.capture?.(active);
    if (result?.catch) result.catch(() => {});
  } catch {
    /* 旧版 preload 没有这个方法，录制仍然可用 */
  }
}
async function saveShortcut(value) {
  if (!validShortcut(value)) {
    hint("请先按下要用的组合键（需含 Ctrl / Alt / Shift 之一）。");
    return;
  }
  try {
    const result = await window.launcher.shortcut(value);
    acceleratorDirty = false;
    shortcutState(result);
    hint("");
    status("快捷键已保存，即刻生效。");
  } catch (error) {
    acceleratorDirty = false;
    $("accelerator").value = savedShortcut;
    hint(error.message);
  }
}
query.addEventListener("input", () => {
  showAll = false;
  status("");
  render();
});
$("all").addEventListener("click", () => {
  showAll = true;
  render();
  query.focus();
});
$("expand").addEventListener("click", () => {
  expanded = !expanded;
  render();
});
$("settings-open").addEventListener("click", () =>
  settings($("settings").hidden),
);
$("shortcut").addEventListener("click", () => settings(true));
$("accelerator").addEventListener("input", () => {
  acceleratorDirty = true;
});
$("accelerator").addEventListener("focus", () => setShortcutCapture(true));
$("accelerator").addEventListener("blur", () => setShortcutCapture(false));
$("accelerator").addEventListener("keydown", (event) => {
  if (!settingsOpen) return;
  if (event.key === "Escape") {
    acceleratorDirty = false;
    $("accelerator").value = savedShortcut;
    hint("");
    return;
  }
  if (modifierKeys.has(event.key)) return;
  const navigation = !event.ctrlKey && !event.altKey && !event.metaKey;
  if (
    navigation &&
    (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))
  )
    return;
  event.preventDefault();
  const next = shortcutFromEvent(event);
  if (next.error) {
    hint(next.error);
    return;
  }
  $("accelerator").value = next.value;
  acceleratorDirty = true;
  hint(conflictHint(next.value));
});
$("settings-close").addEventListener("click", () => {
  settings(false);
  status("");
});
$("close").addEventListener("click", async () => {
  await flushEdgeSave();
  window.launcher.hide();
});
$("shortcut-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void saveShortcut($("accelerator").value);
});
$("reset-shortcut").addEventListener(
  "click",
  () => void saveShortcut("Alt+Space"),
);
document.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    if (!$("settings").hidden) {
      settings(false);
      status("");
    } else if (query.value || showAll) {
      query.value = "";
      showAll = false;
      render();
    } else {
      void flushEdgeSave();
      window.launcher.hide();
    }
  }
  if (!buttons.length || event.target !== query) return;
  if (event.key.startsWith("Arrow")) {
    event.preventDefault();
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      choose(
        (selected + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) %
          buttons.length,
      );
    } else {
      const current = buttons[selected].getBoundingClientRect();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const candidates = buttons
        .map((button, index) => ({
          index,
          rect: button.getBoundingClientRect(),
        }))
        .filter(({ rect }) => direction * (rect.top - current.top) > 1)
        .sort(
          (a, b) =>
            Math.abs(a.rect.top - current.top) -
              Math.abs(b.rect.top - current.top) ||
            Math.abs(a.rect.left - current.left) -
              Math.abs(b.rect.left - current.left),
        );
      choose(candidates[0]?.index ?? (direction > 0 ? 0 : buttons.length - 1));
    }
    buttons[selected].scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter") {
    event.preventDefault();
    void open(buttons[selected].dataset.id);
  }
});
// 仅居中网格模式需要根据窗口宽度重算每行列数；贴边模式下窗口尺寸变化不能重跑 render()，
// 否则会在唤出瞬间与 refresh() 撞车，打断并重播入场动画造成弹出抖动。
window.addEventListener("resize", () => {
  if (surface !== surfaces.edge) render();
});
window.launcher.onRefresh((payload) => void refresh(true, payload));
window.launcher.onParkEdge?.(() => {
  // 收起后取消仍在等待的目录回执，避免已隐藏的工具栏再次开始动画。
  refreshing += 1;
  dock.park();
});
window.launcher.onEdgeMotion?.((visible, sequence, duration) => {
  if (surface !== surfaces.edge) return;
  if (visible) {
    dock.resume();
  } else {
    void dock
      .exit(duration)
      .then((finished) => finished && window.launcher.finishEdgeExit(sequence))
      .catch(() => {
        // 宿主会在渲染无响应时兜底收起。
      });
  }
});
window.launcher.onShortcutPressed?.((value) => {
  if (document.activeElement !== $("accelerator") || typeof value !== "string")
    return;
  $("accelerator").value = value;
  acceleratorDirty = true;
  hint("");
});
if (document.documentElement.dataset.surface === "edge") {
  applySurface("edge");
}
void refresh();
