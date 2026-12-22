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
let dockSide = "right";
let mainTheme = "dark";
let dockAppearance = "auto";
let dockOpacity = 88;
let edgeMode = false;
const defaultSpan = 20;
let lastPartialSpan = defaultSpan;
let committedEdge = normalizeEdge({});
let availableMonitors = [];
let pendingSaveEdge = null;
let edgeSaveInFlight = null;
let rangeTimer;
let stageBackdrop = "split";
let stagePeek = false;
let hoveringCueField = false;
let previewActiveIndex = 0;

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
  const button =
    id &&
    [...(surface === surfaces.edge ? $("dock-scroll").children : buttons)].find(
      (item) => item.dataset.id === id,
    );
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
  drag: () =>
    window.launcher.dragDock().catch((error) => status(error.message)),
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
function resolveDockTheme(appearance = dockAppearance) {
  if (
    appearance === "light" ||
    appearance === "warm" ||
    appearance === "dark"
  ) {
    return appearance;
  }
  return mainTheme === "warm" ? "warm" : "dark";
}
function clampOpacity(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 88;
  return Math.min(100, Math.max(20, Math.round(parsed)));
}
function clampDelay(value) {
  if (value === null || value === undefined || value === "") return 350;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 350;
  const clamped = Math.min(1000, Math.max(0, Math.round(parsed)));
  return Math.round(clamped / 10) * 10;
}
function formatDelay(delayMs) {
  return `${(clampDelay(delayMs) / 1000).toFixed(2)}s`;
}

// ── 设置面板：分段选择与实时效果预览台 ──────────────────────────────────────

const surfaceForm = $("surface-form");
const positionInput = $("dock-position");
const spanInput = $("dock-span");
const followInput = $("dock-follow");
const wholeToggle = $("dock-whole");
const delayInput = $("dock-delay");
const delayValue = $("dock-delay-value");
const opacityInput = $("dock-opacity");
const opacityValue = $("dock-opacity-value");
const cueInput = $("dock-cue");
const previewScreen = $("dock-preview-screen");
const previewBar = $("dock-preview-bar");
const previewCaption = $("dock-preview-caption");
const peekToggle = $("stage-peek-toggle");

function getRadioValue(name, fallback) {
  const checked = surfaceForm.querySelector(`input[name="${name}"]:checked`);
  return checked ? checked.value : fallback;
}
function setRadioValue(name, value, fallback) {
  const radios = [...surfaceForm.querySelectorAll(`input[name="${name}"]`)];
  const exact = radios.find((input) => input.value === String(value));
  const target =
    exact ??
    radios.find((input) => input.value === String(fallback)) ??
    radios[0];
  if (target) target.checked = true;
}
function setDelayValue(delayMs) {
  const safe = clampDelay(delayMs);
  delayInput.value = String(safe);
  delayValue.textContent = formatDelay(safe);
  delayInput.setAttribute("aria-valuetext", `${(safe / 1000).toFixed(2)} 秒`);
}
function renderMonitorOptions(monitors, selectedMonitor) {
  availableMonitors = Array.isArray(monitors) ? monitors : [];
  const row = $("dock-monitor-row");
  const group = $("dock-monitor-group");
  if (availableMonitors.length <= 1) {
    row.hidden = true;
    group.replaceChildren();
    return;
  }
  row.hidden = false;
  const active = availableMonitors.some((item) => item.id === selectedMonitor)
    ? selectedMonitor
    : "auto";
  const options = [{ id: "auto", label: "跟随光标" }, ...availableMonitors];
  group.replaceChildren(
    ...options.map((option) => {
      const label = document.createElement("label");
      label.className = "seg-pill";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "dock-monitor";
      input.value = option.id;
      input.checked = option.id === active;
      const text = document.createElement("span");
      text.textContent = option.label;
      label.append(input, text);
      return label;
    }),
  );
}
function normalizeEdge(edge) {
  // 兼容已启用贴边栏、尚未记录感应范围的旧配置。
  const span = edge.triggerSpan ?? (edge.enabled ? 100 : defaultSpan);
  return {
    enabled: edge.enabled === true,
    delayMs: clampDelay(edge.delayMs),
    side: edge.side ?? "right",
    monitor: edge.monitor,
    position: Math.max(0, Math.min(100, Math.round(edge.position ?? 50))),
    triggerSpan: Math.max(5, Math.min(100, Math.round(span))),
    followCursor: edge.followCursor === true,
    appearance: edge.appearance ?? "auto",
    opacity: clampOpacity(edge.opacity ?? 88),
    cue: edge.cue !== false,
  };
}
function readDraftEdge() {
  const monitorChoice =
    availableMonitors.length > 1
      ? getRadioValue("dock-monitor", "auto")
      : "auto";
  return {
    enabled: getRadioValue("surface", "keyboard") === "edge",
    delayMs: clampDelay(delayInput.value),
    side: getRadioValue("dock-side", "right"),
    ...(monitorChoice && monitorChoice !== "auto"
      ? { monitor: monitorChoice }
      : {}),
    position: positionInput.valueAsNumber,
    triggerSpan: spanInput.valueAsNumber,
    followCursor: followInput.checked,
    appearance: getRadioValue("dock-appearance", "auto"),
    opacity: clampOpacity(opacityInput.value),
    cue: cueInput.checked,
  };
}
function updatePreviewCaption(index = previewActiveIndex) {
  const nodes = [...previewBar.querySelectorAll(".preview-dock-btn")];
  if (!nodes.length) {
    previewCaption.textContent = "";
    return;
  }
  const safeIndex = Math.min(Math.max(0, index), nodes.length - 1);
  previewActiveIndex = safeIndex;
  nodes.forEach((node, at) => {
    if (at === safeIndex) node.dataset.active = "true";
    else delete node.dataset.active;
  });
  previewCaption.textContent =
    nodes[safeIndex].getAttribute("aria-label") ?? "";
  previewScreen.style.setProperty("--preview-index", String(safeIndex));
}
function renderPreviewIcons() {
  const sample = window.launcherDock.orderedEntries(entries).slice(0, 3);
  const nodes = sample.map((entry, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preview-dock-btn";
    btn.setAttribute("aria-label", entry.name);
    btn.append(entryMark(entry));
    btn.addEventListener("pointerenter", () => updatePreviewCaption(idx));
    btn.addEventListener("focus", () => updatePreviewCaption(idx));
    return btn;
  });
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "preview-dock-btn";
  moreBtn.setAttribute("aria-label", "搜索全部功能");
  moreBtn.append(window.launcherDock.searchIcon());
  const moreIdx = nodes.length;
  moreBtn.addEventListener("pointerenter", () => updatePreviewCaption(moreIdx));
  moreBtn.addEventListener("focus", () => updatePreviewCaption(moreIdx));
  nodes.push(moreBtn);
  previewBar.replaceChildren(...nodes);
  previewScreen.style.setProperty("--preview-count", String(nodes.length));
  previewActiveIndex = 0;
  updatePreviewCaption(0);
}
function syncDockPosition({
  enabled,
  side,
  position,
  triggerSpan,
  followCursor,
  cue,
}) {
  const horizontal = side === "top" || side === "bottom";
  const origin = horizontal ? "距左" : "距上";
  const isWhole = triggerSpan === 100;
  if (!isWhole) lastPartialSpan = triggerSpan;
  const positionText = `${origin} ${position}%`;
  const hasPosition = !followCursor || !isWhole || cue;
  positionInput.disabled = !enabled || !hasPosition;
  $("dock-center").disabled = positionInput.disabled;
  $("dock-position-label").textContent = followCursor
    ? isWhole
      ? "提示位置"
      : "感应位置"
    : "停靠位置";
  $("dock-position-value").textContent = positionText;
  positionInput.setAttribute("aria-valuetext", positionText);
  $("dock-span-value").textContent = `${triggerSpan}%`;
  spanInput.setAttribute(
    "aria-valuetext",
    isWhole ? "整边" : `${triggerSpan}%`,
  );
  wholeToggle.setAttribute("aria-pressed", String(isWhole));
  wholeToggle.title = isWhole
    ? `恢复局部感应（${lastPartialSpan}%）`
    : "整条边都能唤出工具栏";

  // 与原生窗口一致，靠近角落时整体平移感应区，保留所选长度。
  const start = Math.max(
    0,
    Math.min(position - triggerSpan / 2, 100 - triggerSpan),
  );
  previewScreen.style.setProperty("--zone-start", `${start}%`);
  previewScreen.style.setProperty("--zone-size", `${triggerSpan}%`);
  previewScreen.style.setProperty("--anchor", `${position}%`);
  previewScreen.style.removeProperty("--pointer");
  const hint = $("dock-preview-hint");
  if (stagePeek || hoveringCueField) {
    hint.textContent = cue ? "收起后，短线标出感应位置" : "收起后不显示提示条";
  } else if (followCursor) {
    hint.textContent = "沿感应区亮线移动鼠标，预览展开位置";
  } else {
    hint.textContent = isWhole
      ? "亮线覆盖整条边，任意位置停留均可唤出"
      : `亮线为感应区 · ${origin} ${start}% – ${start + triggerSpan}%`;
  }
}
function syncDockAppearance() {
  const draft = readDraftEdge();
  syncDockPosition(draft);
  delayValue.textContent = formatDelay(draft.delayMs);
  delayInput.setAttribute(
    "aria-valuetext",
    `${(draft.delayMs / 1000).toFixed(2)} 秒`,
  );
  opacityValue.textContent = `${draft.opacity}%`;
  opacityInput.setAttribute("aria-valuetext", `${draft.opacity}%`);
  const previewTheme = resolveDockTheme(draft.appearance);
  const previewTileAlpha = Math.min(100, Math.round(52 + draft.opacity * 0.48));
  previewScreen.dataset.side = draft.side;
  previewScreen.dataset.dockTheme = previewTheme;
  previewScreen.dataset.backdrop = stageBackdrop;
  previewScreen.dataset.state =
    stagePeek || hoveringCueField ? "hidden" : "open";
  previewBar.inert = previewScreen.dataset.state === "hidden";
  previewScreen.dataset.cue = draft.cue ? "on" : "off";
  previewScreen.style.setProperty("--dock-alpha", `${draft.opacity}%`);
  previewScreen.style.setProperty("--dock-tile-alpha", `${previewTileAlpha}%`);

  dock.setStyle({
    theme: resolveDockTheme(dockAppearance),
    opacity: dockOpacity,
  });
}

document.querySelectorAll(".stage-pill[data-backdrop]").forEach((pill) => {
  pill.addEventListener("click", () => {
    stageBackdrop = pill.dataset.backdrop ?? "split";
    document.querySelectorAll(".stage-pill[data-backdrop]").forEach((item) => {
      item.setAttribute("aria-pressed", String(item === pill));
    });
    syncDockAppearance();
  });
});
peekToggle.addEventListener("click", () => {
  stagePeek = !stagePeek;
  peekToggle.setAttribute("aria-pressed", String(stagePeek));
  syncDockAppearance();
});
$("dock-cue-label").addEventListener("pointerenter", () => {
  hoveringCueField = true;
  syncDockAppearance();
});
$("dock-cue-label").addEventListener("pointerleave", () => {
  hoveringCueField = false;
  syncDockAppearance();
});

function render() {
  if (surface === surfaces.edge) {
    dock.setStyle({
      theme: resolveDockTheme(dockAppearance),
      opacity: dockOpacity,
    });
    dock.render(entries, dockSide);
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
function applySurface(kind, side) {
  const next = kind === "edge" ? "edge" : "center";
  dockSide = side ?? "right";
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
function updateDockSettings() {
  const edgeSelected =
    !surfaceForm.hidden && getRadioValue("surface", "keyboard") === "edge";
  for (const input of surfaceForm.querySelectorAll("#dock-location input")) {
    input.disabled = !edgeSelected;
  }
  $("dock-location").hidden = !edgeSelected;
  $("test-edge-now").hidden = !edgeSelected;
  $("keyboard-settings").hidden = edgeSelected;
  syncDockAppearance();
}
function applyEdgePreference(preference) {
  setRadioValue(
    "surface",
    preference.enabled ? "edge" : "keyboard",
    "keyboard",
  );
  renderMonitorOptions(availableMonitors, preference.monitor);
  setDelayValue(preference.delayMs ?? 350);
  positionInput.value = String(preference.position);
  spanInput.value = String(preference.triggerSpan);
  followInput.checked = preference.followCursor;
  setRadioValue("dock-side", preference.side ?? "right", "right");
  dockSide = preference.side ?? "right";
  dockAppearance = preference.appearance ?? "auto";
  dockOpacity = clampOpacity(preference.opacity ?? 88);
  setRadioValue("dock-appearance", dockAppearance, "auto");
  opacityInput.value = String(dockOpacity);
  cueInput.checked = preference.cue !== false;
  updateDockSettings();
}
function surfaceStatus(text, tone = "muted") {
  const node = $("surface-status");
  node.hidden = !text;
  node.dataset.tone = tone;
  node.textContent = text;
}
function flushEdgeSave() {
  if (rangeTimer !== undefined) {
    window.clearTimeout(rangeTimer);
    rangeTimer = undefined;
    pendingSaveEdge = readDraftEdge();
  }
  if (edgeSaveInFlight) return edgeSaveInFlight;
  if (!pendingSaveEdge) return Promise.resolve(true);
  edgeSaveInFlight = saveEdgeDrafts();
  return edgeSaveInFlight;
}
async function saveEdgeDrafts() {
  try {
    while (pendingSaveEdge && rangeTimer === undefined) {
      const payload = pendingSaveEdge;
      pendingSaveEdge = null;
      try {
        const result = await window.launcher.configureEdge(payload);
        const saved = result?.edge ?? payload;
        committedEdge = normalizeEdge({ ...payload, ...saved });
        // 仅当用户在等待 IPC 期间没有继续操作更新的选项时，才落地确认态，避免旧回包倒覆盖新选择。
        if (!pendingSaveEdge && rangeTimer === undefined) {
          edgeMode = committedEdge.enabled;
          dockSide = committedEdge.side;
          dockAppearance = committedEdge.appearance;
          dockOpacity = committedEdge.opacity;
          if (result?.shortcut) shortcutState(result);
          else $("shortcut").hidden = edgeMode;
          applyEdgePreference(committedEdge);
          surfaceStatus(
            committedEdge.enabled
              ? "已实时生效 · 工具较多时，可滚动、翻页或点末尾的搜索按钮"
              : "已切回快捷键小窗唤起模式",
            "ok",
          );
        }
      } catch (error) {
        if (pendingSaveEdge) continue;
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
function scheduleEdgeSave(debounceMs = 0, liveHint = "") {
  const draft = readDraftEdge();
  edgeMode = draft.enabled;
  dockSide = draft.side;
  dockAppearance = draft.appearance;
  dockOpacity = draft.opacity;
  $("shortcut").hidden = edgeMode;
  updateDockSettings();
  pendingSaveEdge = draft;
  window.clearTimeout(rangeTimer);
  rangeTimer = undefined;
  if (debounceMs > 0) {
    surfaceStatus(liveHint || "正在实时预览，松手自动保存…", "muted");
    rangeTimer = window.setTimeout(() => {
      rangeTimer = undefined;
      void flushEdgeSave();
    }, debounceMs);
    return Promise.resolve();
  }
  surfaceStatus("正在应用…", "muted");
  return flushEdgeSave();
}

for (const input of [positionInput, spanInput]) {
  input.addEventListener("input", () => void scheduleEdgeSave(120));
}
$("dock-center").addEventListener("click", () => {
  positionInput.value = "50";
  void scheduleEdgeSave();
});
wholeToggle.addEventListener("click", () => {
  spanInput.value =
    spanInput.valueAsNumber === 100 ? String(lastPartialSpan) : "100";
  void scheduleEdgeSave();
});
const previewZone = previewScreen.querySelector(".dock-preview-zone");
previewZone.addEventListener("pointermove", (event) => {
  if (!followInput.checked) return;
  const bounds = previewScreen.getBoundingClientRect();
  const side = previewScreen.dataset.side;
  const zone = previewZone.getBoundingClientRect();
  const fraction =
    side === "top" || side === "bottom"
      ? (Math.min(zone.right, Math.max(zone.left, event.clientX)) -
          bounds.left) /
        bounds.width
      : (Math.min(zone.bottom, Math.max(zone.top, event.clientY)) -
          bounds.top) /
        bounds.height;
  previewScreen.style.setProperty("--pointer", `${fraction * 100}%`);
});
previewScreen.addEventListener("pointerleave", () => {
  previewScreen.style.removeProperty("--pointer");
});
surfaceForm.addEventListener("change", (event) => {
  if (event.target?.closest?.(".stage-pills")) return;
  void scheduleEdgeSave(0);
});
delayInput.addEventListener("input", () => {
  const ms = clampDelay(delayInput.value);
  const label =
    ms === 0
      ? "停留时间 0.00s（触边立即展开），松手自动保存…"
      : `停留时间 ${formatDelay(ms)}，松手自动保存…`;
  void scheduleEdgeSave(120, label);
});
opacityInput.addEventListener("input", () => {
  const alpha = clampOpacity(opacityInput.value);
  void scheduleEdgeSave(120, `不透明度 ${alpha}%，松手自动保存…`);
});
surfaceForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void scheduleEdgeSave(0);
});
$("test-edge-now").addEventListener("click", async () => {
  if (await flushEdgeSave()) await window.launcher.hide();
});
window.addEventListener("blur", () => {
  void flushEdgeSave();
});

function applyEntriesResult(result, reset = true) {
  if (result.theme === "warm" || result.theme === "dark") {
    mainTheme = result.theme;
    document.documentElement.dataset.theme = result.theme;
  }
  applySurface(result.surface, result.edge?.side);
  surfaceForm.hidden = !result.edgeSupported;
  availableMonitors = Array.isArray(result.monitors) ? result.monitors : [];
  const editingEdge =
    edgeSaveInFlight || pendingSaveEdge !== null || rangeTimer !== undefined;
  if (result.edge && !editingEdge) {
    committedEdge = normalizeEdge(result.edge);
    edgeMode = committedEdge.enabled;
    applyEdgePreference(committedEdge);
  } else {
    renderMonitorOptions(
      availableMonitors,
      (pendingSaveEdge ?? committedEdge).monitor,
    );
    updateDockSettings();
  }
  entries = result.entries;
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
  if (settingsOpen) renderPreviewIcons();
  if (reset && surface === surfaces.edge) dock.enter();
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
    renderPreviewIcons();
    syncDockAppearance();
    $("settings-close").focus();
  } else {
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
  applySurface("edge", dockSide);
}
void refresh();
