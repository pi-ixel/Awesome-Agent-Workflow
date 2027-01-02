/* global document, window */
/*
 * 启动器与宿主之间的一层薄 shim。
 *
 * 页面本身（launcher.js）是从 Electron 版原样搬过来的：它只认 `window.launcher`
 * 这个对象。这个文件把那几个方法接到 Tauri 命令上，于是三栏搜索、固定项、
 * 快捷键录制这些打磨过的交互一行都不用重写。
 *
 * 为什么不给主窗用同一套：主窗是 React 应用、有服务层；启动器是一次性打开的
 * 纯 DOM 页面，走命令比引入整套状态管理便宜得多。
 */
(function () {
  "use strict";
  var internals = window.__TAURI_INTERNALS__;
  if (window.__aawLauncherSurface === "edge") {
    document.documentElement.dataset.surface = "edge";
  }

  function invoke(command, args) {
    if (!internals || typeof internals.invoke !== "function") {
      return Promise.reject(new Error("启动器没有连上宿主，请重启 AAW。"));
    }
    return internals.invoke(command, args || {}).catch(function (error) {
      throw error instanceof Error
        ? error
        : new Error(
            typeof error === "string" && error ? error : "启动器操作失败。",
          );
    });
  }

  var refresh = null;
  var shortcutPressed = null;
  var parkEdge = null;
  var edgeMotion = null;
  var edgeDisplays = null;

  window.launcher = {
    entries: function () {
      return invoke("launcher_entries");
    },
    open: function (id) {
      return invoke("launcher_open", { id: id });
    },
    showCenter: function (openSettings) {
      return invoke("launcher_show", { openSettings: openSettings === true });
    },
    hide: function () {
      return invoke("launcher_hide");
    },
    finishEdgeExit: function (sequence) {
      return invoke("launcher_hide", { edgeExit: sequence });
    },
    pin: function (id, pinned) {
      return invoke("launcher_pin", { id: id, pinned: pinned === true });
    },
    shortcut: function (value) {
      return invoke("launcher_shortcut", { value: value });
    },
    configureEdge: function (edge, edgeGeometry) {
      return invoke("launcher_shortcut", {
        edge: edge,
        edgeGeometry: edgeGeometry,
      });
    },
    previewEdge: function (edge) {
      return invoke("launcher_edge_preview", { edge: edge });
    },
    onEdgeDisplays: function (callback) {
      edgeDisplays = callback;
    },
    sorting: function (active) {
      return invoke("launcher_shortcut", { dockDrag: active === true });
    },
    saveOrder: function (ids, pinnedCount) {
      return invoke("launcher_order", { ids: ids, pinnedCount: pinnedCount });
    },
    capture: function (active) {
      return invoke("launcher_capture", { active: active === true });
    },
    theme: function () {
      return invoke("launcher_theme");
    },
    onRefresh: function (callback) {
      refresh = callback;
    },
    onShortcutPressed: function (callback) {
      shortcutPressed = callback;
    },
    onParkEdge: function (callback) {
      parkEdge = callback;
    },
    onEdgeMotion: function (callback) {
      edgeMotion = callback;
    },
  };

  // 宿主用 eval 调这些钩子：支持直接附带同步目录快照，避免弹出后再走一轮异步 IPC 引起闪烁或二次重绘。
  window.__launcherRefresh = function (payload) {
    try {
      if (refresh) refresh(payload);
    } catch {
      /* 页面自己的错不该冒到宿主 */
    }
  };
  window.__launcherEdgeDisplays = function (payload) {
    if (edgeDisplays) edgeDisplays(payload);
  };
  window.__launcherParkEdge = function () {
    try {
      if (parkEdge) parkEdge();
    } catch {
      /* 同上 */
    }
  };
  window.__launcherEdgeMotion = function (visible, sequence, duration) {
    if (edgeMotion) edgeMotion(visible, sequence, duration);
  };
  window.__launcherShortcut = function (value) {
    try {
      if (shortcutPressed) shortcutPressed(value);
    } catch {
      /* 同上 */
    }
  };
})();
