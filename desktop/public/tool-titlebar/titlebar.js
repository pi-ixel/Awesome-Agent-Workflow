/* global document, window */

const windowTitle = document.getElementById("window-title");
const pin = document.getElementById("pin");
const maximize = document.getElementById("maximize");
const feedback = document.getElementById("feedback");
const tabs = document.getElementById("tool-tabs");
const dragGap = document.getElementById("drag-gap");
const confirm = document.getElementById("confirm-close");
const closeMessage = document.getElementById("close-message");
const cancelClose = document.getElementById("cancel-close");
windowTitle.textContent = window.__aawToolTitle || "工具";

let queue = Promise.resolve();
let pending = 0;
let renderedTabs = "";
let renderedRevision = -1;

function renderToolTabs(state) {
  const signature = JSON.stringify(state);
  if (renderedTabs === signature) return;
  renderedTabs = signature;
  const focusWasOnTabs = tabs.contains(document.activeElement);
  const wasConfirming = !confirm.hidden;
  windowTitle.hidden = true;
  tabs.hidden = false;
  dragGap.hidden = false;
  document.body.dataset.workspace = "true";
  tabs.replaceChildren();
  let activeButton;
  for (const { id, name } of state.entries) {
    const item = document.createElement("div");
    item.className = "tool-tab";
    const selected = state.active === id;
    item.dataset.active = String(selected);
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "tool-tab-select";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.textContent = name;
    tab.title = name;
    tab.addEventListener("click", () => void perform("activate", id));
    tab.addEventListener("keydown", (event) => {
      const index = state.entries.findIndex((entry) => entry.id === id);
      const direction =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!direction) return;
      event.preventDefault();
      const next =
        (index + direction + state.entries.length) % state.entries.length;
      void perform("activate", state.entries[next].id);
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tool-tab-close";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭「" + name + "」");
    close.title = "关闭此工具";
    close.addEventListener("click", () => void perform("close-tab", id));
    item.append(tab, close);
    tabs.append(item);
    if (selected) activeButton = tab;
  }
  if (activeButton) {
    activeButton.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focusWasOnTabs || (wasConfirming && !state.confirm))
      activeButton.focus();
  }
  confirm.hidden = !state.confirm;
  if (state.confirm) {
    closeMessage.textContent =
      "关闭这 " + state.entries.length + " 个工具？未保存的内容可能丢失。";
    if (!wasConfirming) cancelClose.focus();
  }
}

window.showToolCaptionError = () => {
  feedback.textContent = "操作未完成";
  feedback.hidden = false;
};

function renderState(state) {
  if (!state) return;
  if (state.tabs) {
    // 窗口事件可比前一个命令更早抵达。已绘制新布局时忽略迟到的旧状态。
    if (state.tabs.revision < renderedRevision) return;
    renderedRevision = state.tabs.revision;
    renderToolTabs(state.tabs);
  }
  pin.setAttribute("aria-pressed", String(state.pinned));
  pin.title = state.pinned ? "取消置顶" : "置顶工具窗口";
  const label = state.maximized ? "还原" : "最大化";
  maximize.title = label;
  maximize.setAttribute("aria-label", label);
  maximize.dataset.maximized = String(state.maximized);
}

window.renderToolCaption = renderState;

function invoke(action, toolId) {
  return window.__TAURI_INTERNALS__.invoke("tools_window_caption", {
    action,
    toolId,
  });
}

function perform(action, toolId) {
  if (pending && (action === "read" || action === "drag")) return;
  pending += 1;
  queue = queue
    .then(() => performAction(action, toolId))
    .finally(() => {
      pending -= 1;
    });
}

async function performAction(action, toolId) {
  try {
    const state = await invoke(action, toolId);
    renderState(state);
    if (action === "close" && !confirm.hidden) cancelClose.focus();
    feedback.hidden = true;
  } catch (error) {
    window.showToolCaptionError();
    feedback.title = String(error);
    feedback.hidden = false;
  }
}

document.querySelectorAll("[data-action]").forEach((button) => {
  button.addEventListener("click", () => void perform(button.dataset.action));
});

function drag(event) {
  if (event.button !== 0) return;
  void perform(event.detail === 2 ? "toggle-maximize" : "drag");
}
windowTitle.addEventListener("mousedown", drag);
dragGap.addEventListener("mousedown", drag);
tabs.addEventListener("mousedown", (event) => {
  if (event.target === tabs) drag(event);
});
window.addEventListener("keydown", (event) => {
  if (confirm.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    void perform("cancel-close");
  }
});
window.addEventListener("resize", () => void perform("read"));
void perform("read");
