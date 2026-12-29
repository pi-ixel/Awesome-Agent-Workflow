import { createStore } from "zustand";
import { expect, it, vi } from "vitest";
import { observeWindowEdges, windowEdge } from "../../../src/plugins/workbench/window/windowEdges.ts";

it("窗口四边 12px、四角 16px，内容区和窗外不命中", () => {
  const edge = (x: number, y: number) => windowEdge(x, y, 800, 600);
  expect(edge(11, 200)).toBe("West");
  expect(edge(788, 200)).toBe("East");
  expect(edge(400, 11)).toBe("North");
  expect(edge(400, 588)).toBe("South");
  expect(edge(15, 15)).toBe("NorthWest");
  expect(edge(784, 15)).toBe("NorthEast");
  expect(edge(15, 584)).toBe("SouthWest");
  expect(edge(784, 584)).toBe("SouthEast");
  for (const [x, y] of [[16, 12], [783, 587], [12, 16], [787, 583], [-1, 0], [800, 100]] as const) {
    expect(edge(x, y)).toBeNull();
  }
});

it("窗口拖动避开按钮、分隔线和最大化状态，退出时还原光标", () => {
  const state = createStore<boolean>(() => false);
  const start = vi.fn();
  const stop = observeWindowEdges(state, start);
  const pane = document.createElement("div");
  pane.innerHTML = '<button></button><div role="separator"></div>';
  pane.style.cursor = "help";
  document.body.append(pane);
  const send = (target: Element, type = "pointerdown") => target.dispatchEvent(
    new PointerEvent(type, { clientX: 10, clientY: 80, isPrimary: true, bubbles: true }),
  );
  try {
    for (const child of pane.children) send(child);
    expect(start).not.toHaveBeenCalled();
    send(pane, "pointermove");
    expect(pane.style.cursor).toBe("w-resize");
    send(pane);
    expect(start).toHaveBeenCalledWith("West");
    send(pane, "pointermove");
    state.setState(true);
    expect(pane.style.cursor).toBe("help");
    send(pane);
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    pane.remove();
  }
});
