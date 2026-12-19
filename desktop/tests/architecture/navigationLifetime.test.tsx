import { StrictMode } from "react";
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  takeNavigation,
  useNavigationOnce,
} from "../../src/shared/state/navigationOnce.ts";
import { documentPanelCompatibility } from "../../src/plugins/documents/config.ts";
import { restorePanels } from "../../src/plugins/workbench/layout/panelStorage.ts";

it("一次性定位只在本次挂载有效，同目标的新操作独立领取", () => {
  const request = { name: "same" };
  const mount = () =>
    renderHook((input: typeof request) => useNavigationOnce(input), {
      initialProps: request,
      wrapper: StrictMode,
    });
  const first = mount();
  expect(first.result.current).toBe(request);
  first.rerender(request);
  expect(first.result.current).toBe(request);
  first.unmount();
  const second = mount();
  expect(second.result.current).toBeUndefined();
  const repeated = { ...request };
  second.rerender(repeated);
  expect(second.result.current).toBe(repeated);
  expect(takeNavigation(repeated)).toBe(false);
  second.unmount();
});
it("旧版布局恢复时丢弃目录与行号指令，保留文件引用", () => {
  const tabs = [
    { id: "files", kind: "files", root: "D:/repo", directory: "D:/repo/sub" },
    { id: "file:a", kind: "file", path: "D:/repo/a", line: 35 },
  ];
  const result = restorePanels(
    JSON.stringify({
      version: 1,
      projects: { "D:/repo": { tabs, active: "files", open: true } },
    }),
    [documentPanelCompatibility],
  );
  expect(result["d:/repo"]?.tabs.map((tab) => tab.data)).toEqual([
    undefined,
    { path: "D:/repo/a" },
  ]);
});
