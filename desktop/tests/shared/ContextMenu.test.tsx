/**
 * 侧栏右键/下拉菜单（ContextMenu）测试：
 * - portal 挂 body；placement 落到 fixed 坐标；
 * - 视口越界翻转 side（jsdom 以 innerWidth/innerHeight 桩定）；
 * - Escape 关闭且 preventDefault（消费 Esc 的既有约定）；
 * - pointerdown 外部关闭、面板内不关；
 * - 菜单项点击回调 + 自动关闭（onDismiss）；
 * - danger/disabled/radio 项的样式与语义；
 * - roving focus：ArrowDown/ArrowUp/Home/End 在未禁用项间移动；
 * - 项目行键盘 ContextMenu/Shift+F10：从行矩形开启项目菜单（ProjectTree 集成）。
 *
 * jsdom 无真实几何（getBoundingClientRect 全 0）：翻转/夹取断言以桩定的
 * 视口尺寸 + 0 高度推出，focus 断言走 activeElement；Enter/Space 激活在
 * jsdom 不派发 click（已知限制），激活路径由 onClick 处理器测试承担。
 */
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../src/shared/ui/ContextMenu.tsx";

function renderMenu(
  entries: readonly ContextMenuEntry[],
  overrides?: {
    placement?: { x: number; y: number; side: "bottom" | "top" };
    closing?: boolean;
    onDismiss?: () => void;
  },
): void {
  render(
    <ContextMenu
      entries={entries}
      placement={overrides?.placement ?? { x: 120, y: 80, side: "bottom" }}
      label="测试菜单"
      closing={overrides?.closing ?? false}
      onDismiss={overrides?.onDismiss ?? (() => {})}
    />,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ContextMenu 容器", () => {
  it("portal 挂 body；placement 落到 fixed 坐标", () => {
    renderMenu([{ id: "a", label: "动作一", onSelect: () => {} }]);
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    expect(menu.parentElement).toBe(document.body);
    expect(menu.style.position).toBe("fixed");
    // 视口内坐标原样落位（jsdom 视口 1024x768，无碰撞修正）
    expect(menu.style.left).toBe("120px");
    expect(menu.style.top).toBe("80px");
  });

  it("side=bottom 放不下时翻转到锚点上方（in-top 动画）", () => {
    // 视口 46px、锚点 y=40：下方仅 6px < 8px 边距 → 放不下，触发翻转
    vi.stubGlobal("innerHeight", 46);
    renderMenu([{ id: "a", label: "动作一", onSelect: () => {} }], {
      placement: { x: 100, y: 40, side: "bottom" },
    });
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    // 翻转：y = placement.y - 高度(jsdom 0) - 8 = 32
    expect(menu.style.top).toBe("32px");
    expect(menu.className).toContain("context-menu-in-top");
  });

  it("坐标越界夹取视口边距（左右下各 8px）", () => {
    vi.stubGlobal("innerWidth", 100);
    renderMenu([{ id: "a", label: "动作一", onSelect: () => {} }], {
      placement: { x: 0, y: 4, side: "bottom" },
    });
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    // x = max(8, min(0, 100 - 0 - 8)) = 8；y = max(8, 4) = 8
    expect(menu.style.left).toBe("8px");
    expect(menu.style.top).toBe("8px");
  });

  it("closing 时呈退场动画类", () => {
    renderMenu([{ id: "a", label: "动作一", onSelect: () => {} }], {
      closing: true,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const menu = screen.getByRole("menu", { hidden: true });
    expect(menu).toHaveClass("context-menu-out");
    expect(menu).toHaveAttribute("inert");
  });
});

describe("ContextMenu 关闭语义", () => {
  it("Escape：preventDefault 后回调 onDismiss（Esc 被浮层消费）", () => {
    const onDismiss = vi.fn();
    renderMenu([{ id: "a", label: "动作一", onSelect: () => {} }], {
      onDismiss,
    });
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    const event = createEvent.keyDown(menu, { key: "Escape" });
    fireEvent(menu, event);
    expect(event.defaultPrevented).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("pointerdown 在面板外关闭，面板内不关", () => {
    const onDismiss = vi.fn();
    renderMenu([{ id: "a", label: "动作一", onSelect: () => {} }], {
      onDismiss,
    });
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    fireEvent.pointerDown(menu);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("菜单项点击：先执行 onSelect 再回调 onDismiss（自动关闭）", async () => {
    const onSelect = vi.fn();
    const onDismiss = vi.fn();
    renderMenu([{ id: "a", label: "动作一", onSelect }], { onDismiss });
    await userEvent.click(screen.getByRole("menuitem", { name: "动作一" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("ContextMenu 菜单项语义", () => {
  it("danger 项带危险配色，disabled 项不可点", () => {
    renderMenu([
      { id: "remove", label: "从列表移除", danger: true, onSelect: () => {} },
      { id: "off", label: "不可用动作", disabled: true, onSelect: () => {} },
    ]);
    expect(
      screen.getByRole("menuitem", { name: "从列表移除" }).className,
    ).toContain("text-danger");
    expect(screen.getByRole("menuitem", { name: "不可用动作" })).toBeDisabled();
  });

  it("radio 项以 menuitemradio 呈现并暴露 aria-checked", () => {
    renderMenu([
      {
        id: "projects",
        label: "项目",
        radio: true,
        selected: true,
        onSelect: () => {},
      },
      {
        id: "sessions",
        label: "最近会话",
        radio: true,
        selected: false,
        onSelect: () => {},
      },
    ]);
    expect(screen.getByRole("menuitemradio", { name: "项目" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(
      screen.getByRole("menuitemradio", { name: "最近会话" }),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("roving focus：ArrowDown/ArrowUp/Home/End 在未禁用项间循环", () => {
    renderMenu([
      { id: "off", label: "不可用动作", disabled: true, onSelect: () => {} },
      { id: "a", label: "动作一", onSelect: () => {} },
      { id: "b", label: "动作二", onSelect: () => {} },
      { id: "c", label: "动作三", onSelect: () => {} },
    ]);
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    // 打开即聚焦面板（tabIndex=-1）
    expect(menu).toHaveFocus();

    // disabled 项不参与 roving：第一个落点是「动作一」
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    const first = screen.getByRole("menuitem", { name: "动作一" });
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "动作二" })).toHaveFocus();

    const second = screen.getByRole("menuitem", { name: "动作二" });
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: "End" });
    expect(screen.getByRole("menuitem", { name: "动作三" })).toHaveFocus();

    const last = screen.getByRole("menuitem", { name: "动作三" });
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();

    // 反向从首项循环到末项
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "动作三" })).toHaveFocus();
  });
});

describe("ContextMenu 子菜单", () => {
  const select = vi.fn();
  const entries: ContextMenuEntry[] = [
    {
      id: "folders",
      label: "打开目录",
      children: [
        {
          id: "main",
          label: "主项目",
          description: "D:/项目/main",
          onSelect: select,
        },
        { id: "disabled", label: "不可用", disabled: true, onSelect: select },
        { id: "related", label: "关联项目", onSelect: select },
      ],
    },
    { id: "other", label: "其他操作", onSelect: select },
  ];
  it("悬停展开子菜单，移入子项保持，移向同级操作收起", async () => {
    const user = userEvent.setup();
    select.mockClear();
    renderMenu(entries, { onDismiss: vi.fn() });
    const parent = screen.getByRole("menuitem", { name: "打开目录" });
    await user.hover(parent);
    const child = screen.getByRole("menuitem", { name: "主项目" });
    expect(child).not.toHaveFocus();
    await user.hover(child);
    expect(parent).toHaveAttribute("aria-expanded","true");
    await user.hover(screen.getByRole("menuitem", { name: "其他操作" }));
    expect(screen.queryByRole("menuitem", { name: "主项目" })).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });
  it("父项展开不执行；子项的完整指针操作仅执行一次并关闭整棵菜单", async () => {
    const user = userEvent.setup();
    const dismiss = vi.fn();
    select.mockClear();
    renderMenu(entries, { onDismiss: dismiss });
    const parent = screen.getByRole("menuitem", { name: "打开目录" });
    expect(parent).toHaveAttribute("aria-haspopup", "menu");
    await user.click(parent);
    expect(parent).toHaveAttribute("aria-expanded", "true");
    expect(dismiss).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    const child = screen.getByRole("menuitem", { name: "主项目" });
    expect(child.closest('[role="menu"]')?.parentElement).toBe(document.body);
    expect(child).toHaveFocus();
    await user.click(child);
    expect(select).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
  it("左右方向键切换层级，Esc 逐层返回，Tab 关闭整棵菜单", () => {
    const dismiss = vi.fn();
    renderMenu(entries, { onDismiss: dismiss });
    const parent = screen.getByRole("menuitem", { name: "打开目录" });
    parent.focus();
    fireEvent.keyDown(parent, { key: "ArrowRight" });
    expect(screen.getByRole("menuitem", { name: "主项目" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "关联项目" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(
      screen.queryByRole("menu", { name: "打开目录" }),
    ).not.toBeInTheDocument();
    expect(parent).toHaveFocus();
    fireEvent.keyDown(parent, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(parent).toHaveFocus();
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(parent, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
  it("父菜单更新关闭回调后，子项只调用最新的根关闭入口", () => {
    const previous = vi.fn();
    const latest = vi.fn();
    const props = {
      entries,
      placement: { x: 0, y: 0, side: "bottom" as const },
      label: "根菜单",
      closing: false,
    };
    const view = render(<ContextMenu {...props} onDismiss={previous} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "打开目录" }));
    view.rerender(<ContextMenu {...props} onDismiss={latest} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "主项目" }));
    expect(previous).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });
  it("子菜单打开时，外部指针只触发一次根关闭；关闭中的父子面板均不可交互", () => {
    const dismiss = vi.fn();
    const view = render(
      <ContextMenu
        entries={entries}
        placement={{ x: 0, y: 0, side: "bottom" }}
        label="根菜单"
        closing={false}
        onDismiss={dismiss}
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "打开目录" }));
    fireEvent.pointerDown(document.body);
    expect(dismiss).toHaveBeenCalledTimes(1);
    view.rerender(
      <ContextMenu
        entries={entries}
        placement={{ x: 0, y: 0, side: "bottom" }}
        label="根菜单"
        closing
        onDismiss={dismiss}
      />,
    );
    expect(screen.queryAllByRole("menu")).toHaveLength(0);
    for (const menu of screen.getAllByRole("menu", { hidden: true }))
      expect(menu).toHaveAttribute("inert");
  });
});
