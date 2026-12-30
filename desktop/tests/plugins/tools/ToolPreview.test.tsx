import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ToolPreview } from "../../../src/plugins/tools/ui/ToolPreview.tsx";
import { sampleTool } from "../../fixtures/sampleTool.ts";

it("shows the tool icon and explains the declared AI action without remounting the preview", () => {
  const { container } = render(
    <ToolPreview
      tool={{
        ...sampleTool,
        icon: "📊",
        actions: [
          {
            id: "summarize-rows",
            description: "统计表格行数，返回汇总结果。",
            inputSchema: {
              type: "object",
              properties: { rows: { type: "array" } },
            },
          },
        ],
      }}
    />,
  );
  const frame = container.querySelector("iframe");
  expect(frame).toBeTruthy();
  expect(screen.getByText("📊")).toBeVisible();
  expect(screen.queryByRole("group", { name: "预览视口" })).toBeNull();
  expect(screen.queryByText("窄栏 360px")).toBeNull();
  expect(screen.queryByText("独立窗 880px")).toBeNull();
  const toggle = screen.getByRole("button", { name: "AI 动作 · 1" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(toggle);
  const actions = within(screen.getByRole("region", { name: "AI 动作声明" }));
  expect(actions.getByText("summarize-rows")).toBeVisible();
  expect(actions.getByText("统计表格行数，返回汇总结果。")).toBeVisible();
  expect(actions.getByText("输入字段 rows")).toBeVisible();
  fireEvent.click(toggle);
  expect(screen.queryByRole("region", { name: "AI 动作声明" })).toBeNull();
  expect(container.querySelector("iframe")).toBe(frame);
});

it("makes the absence of an AI action explicit before installation", () => {
  render(<ToolPreview tool={{ ...sampleTool, actions: [] }} />);
  fireEvent.click(screen.getByRole("button", { name: "AI 动作 · 0" }));
  expect(screen.getByText("这个版本尚未声明 AI 可调用的动作。")).toBeVisible();
});
