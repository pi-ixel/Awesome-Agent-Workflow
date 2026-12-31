import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { panelSession } from "../../helpers/panelLocation.tsx";
import { WindowPreview } from "../../../src/plugins/documents/ui/WindowPreview.tsx";
import type { DocumentsService } from "../../../src/plugins/documents/service.ts";
import type { WindowAction } from "../../../src/plugins/host/types.ts";

function mount(binary = false, wrapper?: ReturnType<typeof panelSession>) {
  let dirty = false;
  const textWindow = vi.fn(async (_: string, action: WindowAction) => {
    await Promise.resolve();
    if (action.op === "edit") dirty = true;
    if (action.op === "save") throw Error("外部冲突");
    if (action.op !== "read") return null;
    return {
      version: "v",
      bytes: 320000,
      offset: action.offset,
      content: btoa(action.offset ? "tail\r\nsegment two\r\n" : "hello\r\n"),
      edits: [],
      dirty,
    };
  });
  const documents = {
    textWindow,
    openInFileManager: vi.fn(),
  } as unknown as DocumentsService;
  const path = binary ? "C:/demo.exe" : "C:/demo.log";
  const pinTab=vi.fn();
  const view = render(
    <WindowPreview pinTab={pinTab}
      path={path}
      documents={documents}
      info={{
        version: "v",
        bytes: 320000,
        encoding: "utf-8",
        dirty: false,
        binary,
      }}
      reload={vi.fn()}
    />,
    { wrapper },
  );
  return { view, textWindow, documents, pinTab };
}
it("回到大文件时恢复原分段及段内滚动位置", async () => {
  const wrapper = panelSession();
  const { view } = mount(false, wrapper);
  await screen.findByText("hello");
  fireEvent.click(screen.getByText("下一段"));
  const segment = () => screen.getByLabelText("跳转分段");
  await waitFor(() => expect(segment()).toHaveValue("1"));
  const body = screen.getByLabelText("分段预览");
  body.scrollTop = 360;
  fireEvent.scroll(body);
  view.unmount();
  mount(false, wrapper);
  await screen.findByText("segment two");
  expect(segment()).toHaveValue("1");
  expect(screen.getByLabelText("分段预览").scrollTop).toBe(360);
});
it("二进制文件显示路径和大小，不执行程序", () => {
  const { textWindow, documents } = mount(true);
  expect(screen.getByText("C:/demo.exe")).toBeTruthy();
  expect(textWindow).not.toHaveBeenCalled();
  expect(documents.openInFileManager).not.toHaveBeenCalled();
});
it("切换标签时暂存输入，不写原件", async () => {
  const { view, textWindow,pinTab } = mount();
  await screen.findByText("hello");
  fireEvent.click(screen.getByText("编辑本段"));
  fireEvent.change(await screen.findByRole("textbox"), {
    target: { value: "new\n" },
  });
  expect(pinTab).toHaveBeenCalled();
  view.unmount();
  expect(textWindow).toHaveBeenLastCalledWith("C:/demo.log", {
    op: "edit",
    start: 0,
    end: 7,
    text: "new\r\n",
  });
});
it("保存冲突时保留另存和放弃入口", async () => {
  mount();
  await screen.findByText("hello");
  fireEvent.click(screen.getByText("编辑本段"));
  fireEvent.change(await screen.findByRole("textbox"), {
    target: { value: "new\n" },
  });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("外部冲突"),
  );
  expect(screen.getByText("另存为")).toBeTruthy();
  expect(screen.getByText("放弃并重载")).toBeTruthy();
});

it("分段编辑只消费当前文件保存，设置、旧全部保存和输入法不能写盘", async () => {
  const {textWindow} = mount();
  await screen.findByText("hello");
  fireEvent.click(screen.getByText("编辑本段"));
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, {target: {value:"draft"}});
  for (const options of [{shiftKey:true},{altKey:true},{isComposing:true},{keyCode:229}]) {
    expect(fireEvent.keyDown(input, {key:"s", ctrlKey:true, ...options})).toBe(true);
  }
  expect(textWindow.mock.calls.some(([,op]) => op.op === "save")).toBe(false);
  expect(fireEvent.keyDown(input, {key:"s", ctrlKey:true})).toBe(false);
  await screen.findByText("外部冲突");
});
