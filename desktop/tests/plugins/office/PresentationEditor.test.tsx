import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { panelSession } from "../../helpers/panelLocation.tsx";
import { PresentationEditor } from "../../../src/plugins/office/ui/PresentationEditor.tsx";

it("演示文稿暂时不可用时在原标签重试打开同一份文稿", async () => {
  const host = {
    open: vi
      .fn()
      .mockRejectedValueOnce(new Error("目录暂时不可用"))
      .mockResolvedValue({
        url: "http://127.0.0.1:8123/#token",
        lease: "abc",
        readOnly: true,
      }),
    release: vi.fn().mockResolvedValue(undefined),
    readClipboardText: vi.fn(),
    chooseCopyPath: vi.fn(),
  };
  render(
    <PresentationEditor
      host={host}
      path="/doc.pptx"
      isActive
      append={() => false}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("目录暂时不可用");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByLabelText("doc.pptx");
  expect(host.open).toHaveBeenLastCalledWith("/doc.pptx");
});

it("演示文稿重开时回到上次阅读的幻灯片，忽略其他来源的消息", async () => {
  const origin = "http://127.0.0.1:8123";
  const host = {
    open: vi.fn().mockResolvedValue({
      url: origin + "/#token",
      lease: "abc",
      readOnly: true,
    }),
    release: vi.fn().mockResolvedValue(undefined),
    readClipboardText: vi.fn(),
    chooseCopyPath: vi.fn(),
  };
  const wrapper = panelSession();
  const open = () =>
    render(
      <PresentationEditor
        host={host}
        path="/doc.pptx"
        isActive
        append={() => false}
      />,
      { wrapper },
    );
  const view = open();
  const frame = await screen.findByLabelText<HTMLIFrameElement>("doc.pptx");
  const visit = (source: string, page: number) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin: source,
        data: { kind: "aaw:presentation:page", page },
      }),
    );
  visit(origin, 4);
  visit("https://other.example", 8);
  view.unmount();
  open();
  const next = await screen.findByLabelText<HTMLIFrameElement>("doc.pptx");
  expect(new URL(next.src).searchParams.get("slide")).toBe("4");
});

it("轻拖与松手只同步拖动状态，保留同一个文稿视口", async () => {
  const origin = "http://127.0.0.1:8134";
  const host = {
    open: vi
      .fn()
      .mockResolvedValue({ url: origin, lease: "drag", readOnly: false }),
    release: vi.fn().mockResolvedValue(undefined),
    readClipboardText: vi.fn(),
    chooseCopyPath: vi.fn(),
  };
  const { container, unmount } = render(
    <div data-panel-dragging="false">
      <PresentationEditor
        host={host}
        path="drag.pptx"
        isActive
        append={() => false}
      />
    </div>,
  );
  const workspace = container.firstElementChild!;
  const frame = await screen.findByLabelText<HTMLIFrameElement>("drag.pptx");
  const post = vi
    .spyOn(frame.contentWindow!, "postMessage")
    .mockImplementation(() => {});
  for (const active of [true, false, true, false]) {
    workspace.setAttribute("data-panel-dragging", String(active));
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith(
        { kind: "aaw:presentation:pane-resize", active },
        origin,
      ),
    );
    expect(frame.style.width).toBe("");
    expect(screen.getByLabelText("drag.pptx")).toBe(frame);
  }
  expect(host.open).toHaveBeenCalledOnce();
  expect(host.release).not.toHaveBeenCalled();
  unmount();
});

it("首次加载与宿主换肤都向同一只读预览发送主题", async () => {
  const root = document.documentElement;
  const origin = "http://127.0.0.1:8123";
  const host = {
    open: vi.fn().mockResolvedValue({
      url: `${origin}/#token`,
      lease: "presentation-1",
      readOnly: true,
    }),
    release: vi.fn().mockResolvedValue(undefined),
    readClipboardText: vi.fn().mockResolvedValue(""),
    chooseCopyPath: vi.fn().mockResolvedValue(null),
  };
  const { unmount } = render(
    <PresentationEditor
      host={host}
      path="D:/deck.pptx"
      isActive
      append={() => false}
    />,
  );
  try {
    const frame = await screen.findByLabelText<HTMLIFrameElement>("deck.pptx");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");
    const post = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    root.style.colorScheme = "dark";
    root.style.setProperty("--color-base", "#161616");
    root.style.setProperty("--radius-popover", "12px");
    root.style.setProperty("--shadow-md", "0 4px 6px gray");
    fireEvent.load(frame);
    expect(post.mock.lastCall?.[0]).toMatchObject({
      kind: "aaw:presentation:appearance",
      scheme: "dark",
      colors: { base: "#161616" },
      controls: {
        "radius-popover": "12px",
        "shadow-floating": "0 4px 6px gray",
      },
    });
    expect(post.mock.lastCall?.[1]).toBe(origin);
    root.style.colorScheme = "light";
    root.style.setProperty("--color-base", "#ffffff");
    root.style.setProperty("--radius-popover", "14px");
    root.classList.add("theme-warm");
    await waitFor(() => {
      expect(post.mock.lastCall?.[0]).toMatchObject({
        kind: "aaw:presentation:appearance",
        scheme: "light",
        colors: { base: "#ffffff" },
        controls: { "radius-popover": "14px" },
      });
      expect(post.mock.lastCall?.[1]).toBe(origin);
    });
    expect(host.open).toHaveBeenCalledOnce();
    expect(frame.getAttribute("src")).toBe(`${origin}/#token`);
  } finally {
    unmount();
    root.classList.remove("theme-warm");
    root.style.removeProperty("color-scheme");
    root.style.removeProperty("--color-base");
    root.style.removeProperty("--radius-popover");
    root.style.removeProperty("--shadow-md");
  }
});

it("可编辑文档在预览框内响应表单事件", async () => {
  const host = {
    open: vi.fn().mockResolvedValue({
      url: "http://127.0.0.1:8123/#token",
      lease: "presentation-2",
      readOnly: false,
    }),
    release: vi.fn().mockResolvedValue(undefined),
    readClipboardText: vi.fn().mockResolvedValue(""),
    chooseCopyPath: vi.fn().mockResolvedValue(null),
  };
  render(
    <PresentationEditor
      host={host}
      path="D:/editable.pptx"
      isActive
      append={() => false}
    />,
  );
  expect(await screen.findByLabelText("editable.pptx")).toHaveAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-modals",
  );
});

it("只接收当前编辑框的未保存状态，卸载时清除标签标记", async () => {
  const origin = "http://127.0.0.1:8123";
  const path = "D:/editable.pptx";
  const onDirty =
    vi.fn<(path: string, source: symbol, dirty: boolean) => void>();
  const host = {
    open: vi.fn().mockResolvedValue({
      url: `${origin}/#token`,
      lease: "presentation-3",
      readOnly: false,
    }),
    release: vi.fn().mockResolvedValue(undefined),
    readClipboardText: vi.fn().mockResolvedValue(""),
    chooseCopyPath: vi.fn().mockResolvedValue(null),
  };
  const { unmount } = render(
    <PresentationEditor
      host={host}
      path={path}
      isActive
      append={() => false}
      onDirty={onDirty}
    />,
  );
  const frame =
    await screen.findByLabelText<HTMLIFrameElement>("editable.pptx");
  const report = (from: string, source: Window | null) =>
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: from,
        source,
        data: { kind: "aaw:presentation:dirty", dirty: true },
      }),
    );
  report(origin, window);
  report("http://127.0.0.1:9000", frame.contentWindow);
  expect(onDirty).not.toHaveBeenCalled();
  report(origin, frame.contentWindow);
  const source = onDirty.mock.lastCall?.[1];
  expect(typeof source).toBe("symbol");
  expect(onDirty).toHaveBeenCalledWith(path, source, true);
  const requestClipboard = (from: string) =>
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: from,
        source: frame.contentWindow,
        data: { kind: "aaw:presentation:clipboard", id: "clipboard-1" },
      }),
    );
  requestClipboard("http://127.0.0.1:9000");
  expect(host.readClipboardText).not.toHaveBeenCalled();
  requestClipboard(origin);
  expect(host.readClipboardText).toHaveBeenCalledOnce();
  unmount();
  expect(onDirty).toHaveBeenLastCalledWith(path, source, false);
});
