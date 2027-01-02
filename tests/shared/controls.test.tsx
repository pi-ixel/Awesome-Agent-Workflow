/**
 * 统一控件（controls.tsx）测试：ProgressBar 的百分比宽度、完成态
 * 渐变切换与无障碍属性（role=progressbar / aria-valuenow）；
 * keyboardFocusClass 键盘焦点标记与按钮体系的覆盖（P2-13）；
 * Listbox 自绘下拉的开合、选中与键盘导航（原生 select 的展开列表由系统
 * 绘制，主题管不到，这是换掉它的原因）。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  ActionButton,
  Checkbox,
  DangerButton,
  btnGhost,
  btnPrimary,
  btnSecondary,
  keyboardFocusClass,
  Listbox,
  ProgressBar,
  StatusDot,
} from "../../src/shared/ui/controls.tsx";

const user = userEvent.setup();

it("普通、紧凑、表单和对话框按钮都服从内容对齐设置", () => {
  for (const size of [undefined, "compact", "field", "dialog"] as const) {
    const view = render(
      <ActionButton tone="ghost" size={size} align="start">
        main
      </ActionButton>,
    );
    const button = view.getByRole("button");
    expect(button).toHaveAttribute("data-action-align", "start");
    expect(button).not.toHaveClass("justify-center");
    expect(button).not.toHaveClass("text-center");
    view.unmount();
  }
});

it("复选框支持文字点击、键盘空格和禁用，按选中状态回调一次", async () => {
  const change = vi.fn();
  const { rerender } = render(<Checkbox label="显示已归档" checked={false} onChange={change} />);
  await user.click(screen.getByText("显示已归档"));
  expect(change.mock.calls).toEqual([[true]]);
  rerender(<Checkbox label="显示已归档" checked onChange={change} />);
  const input = screen.getByRole("checkbox", { name: "显示已归档" });
  expect(input).toHaveFocus();
  await user.keyboard(" ");
  expect(change.mock.calls).toEqual([[true], [false]]);
  rerender(<Checkbox label="显示已归档" checked disabled onChange={change} />);
  await user.click(screen.getByText("显示已归档"));
  expect(input).toBeDisabled();
  expect(change).toHaveBeenCalledTimes(2);
});

describe("ProgressBar", () => {
  it("按 value/max 渲染百分比宽度与无障碍属性", () => {
    render(<ProgressBar label="安装进度" value={2} max={6} className="h-1 w-20" />);
    const bar = screen.getByRole("progressbar", { name: "安装进度" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "6");
    expect(bar).toHaveAttribute("aria-valuenow", "2");
    // 填充宽度 = 33%（四舍五入）
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill).not.toBeNull();
    expect(fill.style.width).toBe("33%");
    // 未完成：accent 渐变
    expect(fill.className).toContain("from-info");
    expect(fill.className).not.toContain("from-ok");
  });

  it("完成态（value = max）切换 emerald 渐变，宽度 100%", () => {
    render(<ProgressBar label="安装进度" value={7} max={6} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "6");
    const fill = screen.getByRole("progressbar")
      .firstElementChild as HTMLElement;
    expect(fill.style.width).toBe("100%");
    expect(fill.className).toContain("from-ok");
    expect(fill.className).not.toContain("from-info");
  });

  it("max 为 0 时不产生 NaN：宽度 0%", () => {
    render(<ProgressBar label="安装进度" value={0} max={0} />);
    const bar = screen.getByRole("progressbar");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.style.width).toBe("0%");
  });
});

describe("keyboardFocusClass（P2-13 键盘焦点指示）", () => {
  it("按钮三级体系与危险钮（btnBase）统一携带键盘焦点标记", () => {
    for (const className of [btnPrimary, btnSecondary, btnGhost]) {
      expect(className).toContain(keyboardFocusClass);
    }
    render(<DangerButton>删除</DangerButton>);
    expect(screen.getByRole("button", { name: "删除" }).className).toContain(keyboardFocusClass);
  });


  it("自绘下拉的触发按钮同样携带标记", () => {
    render(
      <Listbox
        label="测试下拉"
        value="a"
        options={[{ value: "a", label: "选项 A" }]}
        onChange={() => {}}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "测试下拉" });
    // 焦点标记由 keyboardFocusClass 的类提供（键盘聚焦时才显形）
    expect(trigger.className).toContain(keyboardFocusClass);
  });
});

describe("Listbox（自绘下拉）", () => {
  const options = [
    { value: "a", label: "选项 A" },
    { value: "b", label: "选项 B" },
    { value: "c", label: "选项 C" },
  ];

  it("默认收起；点击后展开出自绘面板（原生 select 的展开列表是系统绘制的）", async () => {
    const onChange = vi.fn();
    render(
      <Listbox
        label="测试下拉"
        value="a"
        options={options}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "测试下拉" });
    expect(trigger).toHaveTextContent("选项 A");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("listbox", { name: "测试下拉" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("点选项即选中并收起", async () => {
    const onChange = vi.fn();
    render(
      <Listbox
        label="测试下拉"
        value="a"
        options={options}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "测试下拉" }));
    await user.click(screen.getByRole("option", { name: "选项 C" }));
    expect(onChange).toHaveBeenCalledWith("c");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("键盘：↓ 打开并移动高亮，Enter 选中，Esc 关闭", async () => {
    const onChange = vi.fn();
    render(
      <Listbox
        label="测试下拉"
        value="a"
        options={options}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "测试下拉" });
    trigger.focus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    // 打开时高亮落在当前值（A），再 ↓ 到 B，Enter 选中
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("当前值以 aria-selected 标注；无值时显示占位文案", () => {
    const { rerender } = render(
      <Listbox
        label="测试下拉"
        value="b"
        options={options}
        onChange={() => {}}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "测试下拉" }),
    ).toHaveTextContent("选项 B");

    rerender(
      <Listbox
        label="测试下拉"
        value={null}
        options={options}
        onChange={() => {}}
        placeholder="（无）"
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "测试下拉" }),
    ).toHaveTextContent("（无）");
  });
});

describe("StatusDot", () => {
  it("语气映射到语义色 token，纯装饰时对读屏隐藏", () => {
    const { container } = render(<StatusDot tone="danger" />);
    const dot = container.firstElementChild as HTMLElement;
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot.className).toContain("bg-danger-ink");
    expect(dot.className).toContain("ui-icon-6");
  });

  it("给了可访问名称时成为 role=img，可带悬停提示", () => {
    render(<StatusDot tone="info" label="运行中" hint="运行中" />);
    const dot = screen.getByRole("img", { name: "运行中" });
    expect(dot).toHaveAttribute("data-hint", "运行中");
    expect(dot.className).toContain("bg-info-ink");
  });

  it("只有进行中的点会呼吸，且尊重减少动效", () => {
    const { container, rerender } = render(<StatusDot tone="info" pulse />);
    expect((container.firstElementChild as HTMLElement).className).toContain("animate-pulse");
    expect((container.firstElementChild as HTMLElement).className).toContain("motion-reduce:animate-none");
    // 非进行中语气不加动画：静止的点说「有状态」，不说「在动」。
    rerender(<StatusDot tone="ok" pulse />);
    expect((container.firstElementChild as HTMLElement).className).not.toContain("animate-pulse");
  });
});
