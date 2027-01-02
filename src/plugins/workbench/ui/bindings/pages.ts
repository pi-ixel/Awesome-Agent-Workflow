import { useWorkbenchUiValue } from "./layoutView.ts";
import { useWorkbenchEntries } from "./react.ts";

export function useWorkbenchBasePage() {
  // 插件页面借用共用面板时，原来的页面留在下面。
  const viewId = useWorkbenchUiValue(
    (state) => (state.borrowed ?? state).viewId,
  );
  const pages = useWorkbenchEntries("pages");
  return viewId === null
    ? pages.find((page) => page.default)
    : pages.find((page) => page.id === viewId);
}
