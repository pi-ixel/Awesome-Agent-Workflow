import { describe, expect, it } from "vitest";
import { resolvePanelLayout, sidebarDragMaximum } from "../../../src/plugins/workbench/ui/panelLayout.ts";

describe("ZCode 面板尺寸规则", () => {
  it("按比例跟随窗口，保持聊天最小宽度，不因拖宽切成遮罩", () => {
    expect(resolvePanelLayout(1200).width).toBe(540);
    expect(resolvePanelLayout(1600, 0.5).width).toBe(800);
    expect(resolvePanelLayout(1200, 0.95)).toEqual({
      width: 880,
      maximum: 880,
      overlay: false,
    });
  });
  it("仅窗口不足以容纳两栏时使用覆盖布局", () => {
    expect(resolvePanelLayout(500).overlay).toBe(true);
    expect(resolvePanelLayout(620).overlay).toBe(false);
  });
});

it("左栏不能挤掉聊天或停靠栏，窗口本身不足时不强制跳变", () => {
  expect(sidebarDragMaximum(570, 264, 828)).toBe(472);
  expect(sidebarDragMaximum(850, 264, 1400)).toBe(850);
  expect(sidebarDragMaximum(500, 360, 620)).toBe(360);
  expect(sidebarDragMaximum(500, 360, 580)).toBe(360);
});
