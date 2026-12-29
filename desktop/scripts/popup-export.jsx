import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { DiagnosticsWindow } from "../src/plugins/diagnostics/ui/DiagnosticsWindow";
import { createDiagnosticsReader } from "../src/plugins/diagnostics/reader/nativeReader";

// 只替换文件选择器和 IPC 传输。查询条件来自真实组件，导出和落盘交给 Rust。
const reader = createDiagnosticsReader(
  {
    isNative: () => true,
    async request(command, args) {
      if (command === "diagnostics_status")
        return { now: Date.now(), latestId: 1, droppedBatches: 0 };
      if (command === "diagnostics_snapshot")
        return {
          at: Date.now(),
          data: {
            runtime: [],
            connections: [],
            memory: [],
            memorySamplingSupported: false,
          },
        };
      if (command === "diagnostics_query") return window.popupRows;
      if (command === "diagnostics_export") {
        window.popupQuery = args.query;
        return new Promise((resolve) => {
          window.finishExport = resolve;
        });
      }
      throw new Error(command);
    },
  },
  async () => "popup.jsonl",
  () => true,
);
document.body.replaceChildren();
const root = createRoot(
  document.body.appendChild(document.createElement("div")),
);
flushSync(() => root.render(<DiagnosticsWindow reader={reader} />));
const channel = document.querySelector('input[aria-label="模块"]');
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
  channel,
  "browser-popup",
);
channel.dispatchEvent(new Event("input", { bubbles: true }));
function markExport() {
  const button = Array.from(document.querySelectorAll("button")).find((el) =>
    el.textContent.includes("导出匹配日志"),
  );
  if (button) button.id = "export-popup";
}
markExport();
new MutationObserver(markExport).observe(document.body, {
  subtree: true,
  childList: true,
});
