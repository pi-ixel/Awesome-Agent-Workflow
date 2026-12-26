// @vitest-environment jsdom
import "./searchTiming.ts";
import { fixture, DocumentAnnotationContext } from "./contextFixture.ts";
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import { GlobalSearch } from "../../../../src/plugins/documents/search/GlobalSearch.tsx";
import {
  hitKey,
  location,
  receiveLocation,
  type Grant,
  type Hit,
} from "../../../../src/plugins/documents/search/textLocation.ts";
import type { DocumentsService } from "../../../../src/plugins/documents/service.ts";
import { revealJavaTarget } from "../../../../src/plugins/documents/ui/javaDefinition.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});
const root = "D:/shop";
const a = {
  path: root + "/src/A.java",
  line: 1,
  column: 1,
  dirty: false,
  snippet: "search()",
};
const b = {
  ...a,
  path: root + "/src/B.java",
  line: 2,
  column: 4,
  snippet: "😀 search()",
};
const files = new Map([
  [a.path, "search()\nnext"],
  [b.path, "before\r\n😀 search()\r\nafter"],
]);
function setup(items: Hit[] = [a, b]) {
  let active = true;
  let change = () => {};
  const grant = {
    id: "s1",
    root,
    current: () => active,
    textPage: vi.fn(() => Promise.resolve(({ items, done: true, partial: false }))),
    textConfirm: vi.fn(() => Promise.resolve(true)),
    textClose: vi.fn(),
    invalidate: vi.fn(),
  };
  const preview = vi.fn((path: string) => Promise.resolve(({
    kind: "text",
    content: files.get(path)!,
  })));
  const documents = {
    codeNavigation: grant,
    isActive: () => active,
    preview,
    watch: vi.fn((_root: string, _paths: unknown, fn: () => void) => {
      change = fn;
      return Promise.resolve(() => {});
    }),
  } as unknown as DocumentsService;
  const openPath = vi.fn(
    (
      _project: string,
      _path: string,
      _line?: number,
      active?: () => boolean,
      opened?: () => void,
    ) => {
      if (!active?.()) return Promise.resolve(false);
      opened?.();
      return Promise.resolve(true);
    },
  );
  const el = document.createElement("button");
  document.body.append(el);
  el.focus();
  const draft = fixture(root);
  render(
    <DocumentAnnotationContext.Provider value={draft.editor}>
      <GlobalSearch
        root={root}
        current={() => active}
        documents={documents}
        navigation={{ openPath, openFileTree: vi.fn() }}
      />
    </DocumentAnnotationContext.Provider>,
  );
  const enter = () =>
    fireEvent.keyDown(el, { key: "f", ctrlKey: true, shiftKey: true });
  const search = (query = "search") => {
    enter();
    const field = screen.getByLabelText("搜索内容");
    fireEvent.change(field, { target: { value: query } });
    return field;
  };
  return {
    grant,
    draft,
    preview,
    el,
    openPath,
    enter,
    search,
    change: () => act(() => change()),
    revoke: () => {
      active = false;
    },
  };
}
it("单击和方向键只预览，Enter 正式打开当前项并交付 UTF-16 范围", async () => {
  const { grant, openPath, search } = setup();
  const field = search();
  const rows = await screen.findAllByRole("option");
  expect(screen.getAllByRole("group")).toHaveLength(2);
  fireEvent.click(rows[1]!);
  await screen.findByText("search", { selector: "mark" });
  expect(screen.getByLabelText("代码预览").textContent).toContain("after");
  fireEvent.keyDown(field, { key: "ArrowUp" });
  expect(rows[0]!.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(openPath).not.toHaveBeenCalled();
  const receive = vi.fn(() => true);
  const stop = receiveLocation(grant as unknown as Grant, receive);
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(openPath).toHaveBeenCalledWith(
      root,
      b.path,
      2,
      expect.any(Function),
      expect.any(Function),
    ),
  );
  expect(receive).toHaveBeenCalledWith(
    expect.objectContaining({
      path: b.path,
      range: {
        start: { line: 1, character: 3 },
        end: { line: 1, character: 9 },
      },
    }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  stop();
});
it("Esc 归还焦点并关闭游标，重开恢复目录、查询、选中项和滚动，双击打开", async () => {
  const { search, enter, grant, el, openPath } = setup();
  const field = search();
  fireEvent.click(screen.getByLabelText("筛选目录"));
  fireEvent.change(screen.getByLabelText("相对目录"), {
    target: { value: "src" },
  });
  const rows = await screen.findAllByRole("option");
  fireEvent.click(rows[1]!);
  const list = screen.getByRole("listbox");
  list.scrollTop = 48;
  fireEvent.scroll(list);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(document.activeElement).toBe(el);
  expect(grant.textClose).toHaveBeenCalled();
  enter();
  expect(screen.getByDisplayValue("src")).toBeTruthy();
  expect(screen.getByDisplayValue("search")).toBeTruthy();
  const restored = await screen.findAllByRole("option");
  expect(restored[1]!.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("listbox").scrollTop).toBe(48);
  fireEvent.doubleClick(restored[1]!);
  await waitFor(() =>
    expect(openPath).toHaveBeenCalledWith(
      root,
      b.path,
      2,
      expect.any(Function),
      expect.any(Function),
    ),
  );
});
it("同文件多行分组；草稿只读，不读取越界项或错误版本", async () => {
  const { search, preview, openPath, grant } = setup([
    { ...a, dirty: true },
    { ...a, line: 2 },
    { ...b, path: "D:/other/B.java" },
  ]);
  grant.textConfirm.mockResolvedValue(false);
  const field = search();
  const rows = await screen.findAllByRole("option");
  expect(rows).toHaveLength(2);
  expect(screen.getAllByRole("group")).toHaveLength(1);
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.doubleClick(rows[1]!);
  await screen.findByText(/无法核实匹配位置/);
  expect(preview).not.toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
});
it("文件变化或撤权后拒绝迟到的预览与打开", async () => {
  const { search, grant, revoke, change, openPath, preview } = setup();
  let resolve!: (ok: boolean) => void;
  grant.textConfirm.mockImplementation(
    () =>
      new Promise<boolean>((r) => {
        resolve = r;
      }),
  );
  const field = search();
  await screen.findAllByRole("option");
  fireEvent.keyDown(field, { key: "Enter" });
  change();
  revoke();
  await act(() => Promise.resolve(resolve(true)));
  expect(preview).not.toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
  expect(screen.queryAllByRole("option")).toHaveLength(0);
});
it("终端、浏览器及输入法保留快捷键", () => {
  const { el } = setup();
  for (const id of ["terminal-panel", "browser-panel"]) {
    el.dataset.testid = id;
    fireEvent.keyDown(el, { key: "f", ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  delete el.dataset.testid;
  fireEvent.keyDown(el, {
    key: "f",
    ctrlKey: true,
    shiftKey: true,
    isComposing: true,
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("UTF-16 校验拒绝陈旧列，实际选区不包含行号", () => {
  expect(
    location({ ...b, column: 3 }, "search", files.get(b.path)!),
  ).toBeNull();
  expect(hitKey(b)).not.toEqual(hitKey({ ...b, column: 3 }));
  const host = document.createElement("div");
  document.body.append(host);
  host.innerHTML =
    '<div data-file-line="2">2<code>😀 <span>search</span>()</code></div>';
  const span = host.querySelector("span")!;
  span.scrollIntoView = vi.fn();
  host.querySelector("code")!.scrollIntoView = vi.fn();
  expect(
    revealJavaTarget(host, location(b, "search", files.get(b.path)!)!),
  ).toBe(true);
  expect(window.getSelection()?.toString()).toEqual("search");
});
it("正式标签未激活前保留浮层，换词后拒绝延迟激活", async () => {
  const { search, openPath } = setup();
  let delivered: (() => void) | undefined;
  openPath.mockImplementation((_p, _f, _line, _active, done) => {
    delivered = done;
    return Promise.resolve(true);
  });
  const field = search();
  await screen.findAllByRole("option");
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(delivered).toBeDefined());
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.change(field, { target: { value: "new query" } });
  act(() => delivered?.());
  expect(screen.getByRole("dialog")).toBeTruthy();
});
it("空首页继续读取，不完整页显示状态，旧查询回包不能覆盖新词", async () => {
  const { grant, search } = setup();
  let late!: (r: { items: Hit[]; done: boolean; partial: boolean }) => void;
  grant.textPage
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          late = r;
        }),
    )
    .mockResolvedValueOnce({ items: [], done: false, partial: false })
    .mockResolvedValueOnce({ items: [b], done: true, partial: true });
  const field = search("first");
  await waitFor(() => expect(grant.textPage).toHaveBeenCalledTimes(1));
  fireEvent.change(field, { target: { value: "search" } });
  await screen.findByRole("option");
  await act(() => Promise.resolve(late({ items: [a], done: true, partial: false })));
  expect(screen.getByRole("group").getAttribute("aria-label")).toBe(
    "src/B.java",
  );
  expect(screen.getByRole("status").textContent).toContain("部分结果");
});
it("目标读取期间失效，丢弃正文，不显示高亮", async () => {
  const { grant, search } = setup();
  grant.textConfirm.mockResolvedValueOnce(true).mockResolvedValue(false);
  search();
  await screen.findByText(/无法安全预览/);
  expect(screen.queryByLabelText("代码预览")).toBeNull();
});
import { useCodeNavigation } from "../../../../src/plugins/documents/codeNavigation/useCodeNavigation.ts";
import { revealLocation } from "../../../../src/plugins/documents/search/textLocation.ts";
it("延迟挂载的文件视图兼容 Windows 路径，正文不一致时不交付选区", () => {
  const { grant } = setup();
  const typed = grant as unknown as Grant;
  Object.assign(grant, { cancel: vi.fn() });
  const docs = {
    codeNavigation: typed,
    isActive: () => true,
    watch: () => Promise.resolve(() => {}),
  } as unknown as DocumentsService;
  const text = files.get(b.path)!;
  const target = location(
    { ...b, path: b.path.replaceAll("/", "\\") },
    "search",
    text,
  )!;
  const old = Object.getOwnPropertyDescriptor(HTMLElement.prototype,"scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  function View({ source }: { source: string }) {
    const { view } = useCodeNavigation(
      docs,
      root,
      b.path,
      source,
      vi.fn(),
      vi.fn(),
    );
    return (
      <div ref={view}>
        <div data-file-line="2">
          <code>
            😀 <span>search</span>()
          </code>
        </div>
      </div>
    );
  }
  try {
    window.getSelection()?.removeAllRanges();
    revealLocation(typed, target);
    const mounted = render(<View source={"wrong"} />);
    expect(window.getSelection()?.toString()).toBe("");
    mounted.rerender(<View source={text} />);
    expect(window.getSelection()?.toString()).toBe("search");
    mounted.unmount();
  } finally {
    if (old) Object.defineProperty(HTMLElement.prototype,"scrollIntoView",old); else Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView");
  }
});
it("全文加入当前会话保留 CRLF 和 UTF-16 位置，不打开或发送", async () => {
  const { draft, search, openPath } = setup([b]);
  const field = search();
  await screen.findByRole("option");
  expect(draft.put).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await waitFor(() =>
    expect(draft.put).toHaveBeenCalledWith(draft.editor.activeScope!(root), [
      expect.objectContaining({
        project: root,
        path: b.path,
        quote: "search",
        offset: 11,
        startLine: 2,
        endLine: 2,
      }),
    ]),
  );
  expect(openPath).not.toHaveBeenCalled();
});
it("全文核验中切换工作区再返回，不能追加旧位置", async () => {
  const { draft, search, grant } = setup();
  const field = search();
  await screen.findAllByRole("option");
  let done!: () => void;
  grant.textConfirm.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        done = () => resolve(true);
      }),
  );
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  act(() => {
    draft.workspace.setState({ activePath: "D:/else" });
    draft.workspace.setState({ activePath: root });
  });
  await act(() => Promise.resolve(done()));
  expect(draft.put).not.toHaveBeenCalled();
});
it("匹配开关和文件掩码进入首个请求，重开保留，正则错误不算空结果", async () => {
  const { grant, search, enter } = setup([]);
  grant.textPage.mockRejectedValueOnce("正则表达式无效或过于复杂");
  const field = search("[");
  for (const name of ["区分大小写", "全字匹配", "正则表达式", "筛选目录"])
    fireEvent.click(screen.getByLabelText(name));
  fireEvent.change(screen.getByLabelText("包含文件掩码"), {
    target: { value: "**/Api?.java" },
  });
  fireEvent.change(screen.getByLabelText("排除文件掩码"), {
    target: { value: "**/test/**" },
  });
  await waitFor(() =>
    expect(screen.getAllByText(/正则表达式无效/).length).toBeGreaterThan(0),
  );
  expect(screen.queryByText("未找到匹配行")).toBeNull();
  expect(grant.textPage).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      query: "[",
      caseSensitive: false,
      wholeWord: true,
      regex: true,
      includeMask: "**/Api?.java",
      excludeMask: "**/test/**",
    }),
  );
  fireEvent.keyDown(field, { key: "Escape" });
  enter();
  expect(screen.getByLabelText("正则表达式").getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(
    screen.getByLabelText<HTMLInputElement>("排除文件掩码").value,
  ).toBe("**/test/**");
});
it("同一行两个变长命中可分别预览和定位，UTF16 以实际文本计", async () => {
  const snippet = "😀 API12 api3",
    path = root + "/src/C.java";
  files.set(path, "before\r\n" + snippet + "\r\nafter");
  const { search, grant } = setup([
    {
      ...b,
      path,
      snippet,
      column: 4,
      endColumn: 9,
      matched: "API12",
      snippetOffset: 3,
    },
    {
      ...b,
      path,
      snippet,
      column: 10,
      endColumn: 14,
      matched: "api3",
      snippetOffset: 9,
    },
  ]);
  const input = search("api[0-9]+");
  fireEvent.click(screen.getByLabelText("区分大小写"));
  fireEvent.click(screen.getByLabelText("正则表达式"));
  const rows = await screen.findAllByRole("option");
  expect(rows).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toContain("1 行 · 2 处");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await waitFor(() =>
    expect(
      screen.getByLabelText("代码预览").querySelector("mark")?.textContent,
    ).toBe("api3"),
  );
  const receive = vi.fn(() => true);
  const stop = receiveLocation(grant as unknown as Grant, receive);
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({
        range: {
          start: { line: 1, character: 9 },
          end: { line: 1, character: 13 },
        },
      }),
    ),
  );
  stop();
});

it("物理 KeyF 在非英文布局可用，输入法合成及终端快捷键不被抢走", () => {
  const { el } = setup();
  const key = {key:"ф", code:"KeyF", ctrlKey:true, shiftKey:true};
  expect(fireEvent.keyDown(el, {...key,isComposing:true})).toBe(true);
  el.classList.add("xterm");
  expect(fireEvent.keyDown(el,key)).toBe(true);
  el.classList.remove("xterm");
  expect(fireEvent.keyDown(el,key)).toBe(false);
  expect(screen.getByLabelText("搜索内容")).toHaveFocus();
});

it("再次按下全文快捷键重新聚焦并选中查询，不重开浮层", () => {
  const {search} = setup();
  const field = search("search");
  const button = screen.getByRole("button", {name:"全字匹配"});
  act(() => button.focus());
  fireEvent.keyDown(button, {key:"F",ctrlKey:true,shiftKey:true});
  expect(field).toHaveFocus();
  expect(screen.getByLabelText("搜索内容")).toBe(field);
});
