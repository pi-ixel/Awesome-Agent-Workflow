// @vitest-environment jsdom
import "./searchTiming.ts";
import { editorFocusChanged } from "../../../../src/plugins/documents/editor/chatContext.ts";
import { fixture, DocumentAnnotationContext, searchShortcuts } from "./contextFixture.ts";
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import { navigationScope } from "../../../../src/plugins/host/filesystem/codeNavigation.ts";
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
function setup(
  items: Hit[] = [a, b],
  editor?: Partial<DocumentsService["editor"]>,
  textWindow?: DocumentsService["textWindow"],
  keys?: ReturnType<typeof searchShortcuts>,
) {
  let active = true;
  let change = () => {};
  const grant = {
    id: "s1",
    root,
    current: () => active,
    textPage: vi.fn<Grant["textPage"]>(() =>
      Promise.resolve({ items, done: true, partial: false }),
    ),
    textConfirm: vi.fn(() => Promise.resolve(true)),
    textClose: vi.fn(),
    invalidate: vi.fn(),
  };
  const preview = vi.fn((path: string) => Promise.resolve(({
    kind: "text",
    content: files.get(path)!,
  })));
  const documents = {
    editor,
    textWindow,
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
        shortcutScope={() => documents}
        navigation={{ openPath, openFileTree: vi.fn() }}
      />
    </DocumentAnnotationContext.Provider>,
    { wrapper: keys?.wrapper },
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
it("全文搜索保留输入框的删词、移动选区、撤销和粘贴，不误加引用或重选查询", async () => {
  const keys = searchShortcuts();
  const { draft, search, openPath } = setup([b], undefined, undefined, keys);
  const field = search() as HTMLInputElement;
  const button = await screen.findByText(/加入当前会话/);
  const edits = [
    "Ctrl+Backspace", "Ctrl+Delete", "Ctrl+Shift+Backspace", "Ctrl+ArrowLeft",
    "Ctrl+Shift+ArrowRight", "Ctrl+Home", "Ctrl+Shift+End", "Ctrl+Z", "Ctrl+Y",
    "Ctrl+Shift+Z", "Ctrl+Insert", "Ctrl+Shift+V", "Ctrl+Space",
  ];
  const edit = (binding: string) => {
    const key = binding.split("+").at(-1)!;
    return fireEvent.keyDown(field, {
      key: key === "Space" ? " " : key,
      ctrlKey: true,
      shiftKey: binding.includes("Shift+"),
    });
  };
  for (const binding of edits) expect(edit(binding), binding).toBe(true);
  expect(button.textContent?.trim()).toBe("＋ 加入当前会话");
  act(() => keys.service.update("global.projectSearch", edits, true));
  field.setSelectionRange(2, 3);
  for (const binding of edits) expect(edit(binding), binding).toBe(true);
  expect([field.selectionStart, field.selectionEnd]).toEqual([2, 3]);
  expect(draft.put).not.toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
});

it("全文搜索保留手动添加，不再响应原快捷键", async () => {
  const keys = searchShortcuts();
  const { draft, search, openPath } = setup([a, b], undefined, undefined, keys);
  const field = search();
  const button = await screen.findByText(/加入当前会话/);
  expect(button.textContent?.trim()).toBe("＋ 加入当前会话");
  expect(fireEvent.keyDown(field, { key: "Enter", ctrlKey: true })).toBe(true);
  expect(draft.put).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(draft.put).toHaveBeenCalledTimes(1));
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.click(button);
  await waitFor(() => expect(draft.put).toHaveBeenCalledTimes(2));
  expect(draft.put).toHaveBeenLastCalledWith(draft.editor.activeScope!(root), [
    expect.objectContaining({ quote: "search", path: b.path }),
  ]);
  expect(openPath).not.toHaveBeenCalled();
});

it("全文加入当前会话保留 CRLF 和 UTF-16 位置，不打开或发送", async () => {
  const { draft, search, openPath } = setup([b]);
  search();
  await screen.findByRole("option");
  expect(draft.put).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText(/加入当前会话/));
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
  search();
  await screen.findAllByRole("option");
  let done!: () => void;
  grant.textConfirm.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        done = () => resolve(true);
      }),
  );
  fireEvent.click(await screen.findByText(/加入当前会话/));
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
it(
  "1501 个命中逐页可达，空时间片不跳号，回翻不保留整个列表",
  { timeout: 20_000 },
  async () => {
    const path = root + "/src/Many.java";
    files.set(path, "search\n".repeat(1501));
    const { search, grant, openPath } = setup();
    const offsets: number[] = [];
    grant.textPage.mockImplementation((_id, _filters, offset = 0) => {
      offsets.push(offset);
      const count = offsets.length === 2 ? 0 : Math.min(32, 1501 - offset);
      const items = Array.from({ length: count }, (_, i) => ({
        ...a,
        path,
        line: offset + i + 1,
        proof: "proof-" + (offset + i + 1),
      }));
      return Promise.resolve({
        items,
        offset,
        nextOffset: offset + count,
        done: offset + count === 1501,
        partial: false,
      });
    });
    const field = search();
    const rendered = () =>
      Array.from(document.querySelectorAll('[role="option"]'), (row) =>
        row.getAttribute("title"),
      );
    for (let n = 1; n <= 12; n++) {
      await waitFor(() => {
        expect(screen.queryByText("第 " + n + " 页")).not.toBeNull();
        expect(screen.getByText("下一页").closest("button")?.disabled).toBe(
          n === 12,
        );
        const rows = rendered();
        expect(rows.length).toBe(n === 12 ? 93 : 128);
        expect(rows[0]).toBe("src/Many.java:" + ((n - 1) * 128 + 1) + ":1");
        expect(rows.at(-1)).toBe(
          "src/Many.java:" + Math.min(n * 128, 1501) + ":1",
        );
      });
      if (n === 1) {
        expect(offsets).toEqual([0, 32, 32, 64, 96, 128]);
        fireEvent.click(screen.getByText("下一页"));
      } else if (n < 12) fireEvent.keyDown(field, { key: "PageDown" });
    }
    expect(offsets.slice(2)).toEqual(
      Array.from({ length: 46 }, (_, i) => (i + 1) * 32),
    );
    fireEvent.keyDown(field, { key: "ArrowUp" });
    await waitFor(() =>
      expect(
        document.querySelector('[aria-selected="true"]')?.getAttribute("title"),
      ).toBe("src/Many.java:1408:1"),
    );
    expect(offsets).toContain(1280);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    await screen.findByTitle("src/Many.java:1501:1");
    fireEvent.doubleClick(screen.getByTitle("src/Many.java:1501:1"));
    await waitFor(() => expect(openPath).toHaveBeenCalled());
    expect(grant.textConfirm).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ line: 1501, proof: "proof-1501" }),
    );
    files.delete(path);
  },
);

function chunks(text: string) {
  const bytes = new TextEncoder().encode(text);
  return vi.fn<NonNullable<DocumentsService["textWindow"]>>((_path, action) => {
    if (action.op !== "read") throw Error();
    const { offset } = action;
    return Promise.resolve({
      bytes: bytes.length, offset, version: "v1", edits: [], dirty: false,
      content: btoa(String.fromCharCode(...bytes.subarray(offset, offset + 8192))),
    });
  });
}
it("长行预览只读签收的首尾窗口，正式打开再交付完整 UTF-16 位置", async () => {
  const prefix = "\uFEFFbefore\r\n🧭 ";
  const match = "a".repeat(300000) + "终点";
  const text = prefix + match + "🚀\r\nafter";
  const hitByte = new TextEncoder().encode(prefix).length;
  const row = {
    ...b, endColumn: 4 + match.length, matched: "a".repeat(256),
    matchedTruncated: true, proof: "signed", hitByte,
    endByte: hitByte + new TextEncoder().encode(match).length,
  };
  const read = chunks(text);
  const { grant, preview, search } = setup([row], undefined, read);
  const field = search("a+");
  const context = await screen.findByLabelText("代码预览");
  expect(context.textContent).toMatch(/before.*🧭 .*….*终点🚀.*after/);
  expect(context.textContent.length).toBeLessThan(4096);
  expect(read).toHaveBeenCalledTimes(2);
  expect(preview).not.toHaveBeenCalled();
  const receive = vi.fn(() => true);
  const stop = receiveLocation(grant as unknown as Grant, receive);
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(receive).toHaveBeenCalledWith({
    path: b.path, text, range: {
      start: { line: 1, character: 3 }, end: { line: 1, character: 3 + match.length },
    },
  }));
  stop();
});
it.each([true, false])("旧宿主和新宿主均能预览跨块字符，命中坐标 %s", async (modern) => {
  const prefix = "\uFEFF" + "x".repeat(8185) + "\r\n🧭 ";
  const bytes = new TextEncoder().encode(prefix).length;
  const row = {
    ...b, matched: "search", proof: "signed",
    ...(modern ? { hitByte: bytes, endByte: bytes+6 } : {}),
  };
  const read = chunks(prefix + "search\rafter");
  const { search } = setup([row], undefined, read);
  search();
  const context = await screen.findByLabelText("代码预览");
  expect(context.querySelector("mark")?.textContent).toBe("search");
  expect(context.textContent).toContain("🧭 search3after");
  if (modern) expect(read).toHaveBeenCalledTimes(1);
});
it.each(["未签收", "版本变化"])("未签收偏移不可读取，窗口版本不一致时不展示 · %s", async (mode) => {
  const row = { ...a, matched: "a", matchedTruncated: true, endColumn: 9001, hitByte: 0, endByte: 9000 };
  const source = chunks("a".repeat(9000));
  const read: DocumentsService["textWindow"] = async (path, action) => {
    const chunk = await source(path, action);
    return chunk?.offset ? { ...chunk, version: "v2" } : chunk;
  };
  const { search } = setup([mode === "未签收" ? row : {...row, proof:"signed"}], undefined, read);
  search("a+");
  await screen.findByText("无法安全预览该位置，请重新搜索");
  expect(source).toHaveBeenCalledTimes(mode === "未签收" ? 0 : 2);
});
it("长草稿只显示命中附近，不复制整行到预览 DOM", async () => {
  const left = "🧭".repeat(160000);
  const text = left + "search" + "末".repeat(140000);
  const doc = {
    path: a.path, base: "disk", text, docId: "draft", bufferVersion: 2,
    savedVersion: 1, conflict: false, saving: false, error: null,
  };
  const { search, preview } = setup([{ ...a, column:left.length+1, dirty:true, proof:"signed" }], {snapshot:()=>doc});
  search();
  const context = await screen.findByLabelText("代码预览");
  expect(context.textContent).toContain("🧭search末");
  expect(context.textContent.length).toBeLessThan(4200);
  expect(preview).not.toHaveBeenCalled();
});
it("已核实的普通草稿优先于磁盘，长正则命中以完整 UTF-16 范围打开", async () => {
  const text = "🧭 " + "a".repeat(700);
  const row = {
    ...a,
    dirty: true,
    column: 4,
    endColumn: 704,
    matched: "a".repeat(256),
    snippet: "a".repeat(376),
    snippetOffset: 0,
    matchedTruncated: true,
    proof: "draft-receipt",
  };
  const doc = {
    path: a.path,
    base: "disk",
    text,
    docId: "draft",
    bufferVersion: 2,
    savedVersion: 1,
    conflict: false,
    saving: false,
    error: null,
  };
  const { search, grant, preview } = setup([row], { snapshot: () => doc });
  const field = search("a+");
  await screen.findByLabelText("仅显示匹配前缀");
  const result = await screen.findByLabelText("代码预览");
  expect(result.querySelector("mark")?.textContent).toBe(text.slice(3));
  expect(location({ ...row, proof: undefined }, "a+", text)).toBeNull();
  expect(location({ ...row, endColumn: 705 }, "a+", text)).toBeNull();
  const receive = vi.fn(() => true);
  const stop = receiveLocation(grant as unknown as Grant, receive);
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({
        text,
        range: {
          start: { line: 0, character: 3 },
          end: { line: 0, character: 703 },
        },
      }),
    ),
  );
  expect(grant.textConfirm).toHaveBeenCalledWith(expect.any(String), row);
  expect(preview).not.toHaveBeenCalled();
  stop();
});

it("跨草稿版本的迟到正文不展示，也不以磁盘替代", async () => {
  let version = 2;
  const { search, grant, preview } = setup(
    [{ ...a, dirty: true, proof: "proof" }],
    {
      snapshot: () => ({
        path: a.path,
        base: "disk",
        text: "search()",
        docId: "draft",
        bufferVersion: version,
        savedVersion: 1,
        conflict: false,
        saving: false,
        error: null,
      }),
    },
  );
  grant.textConfirm.mockImplementationOnce(() => {
    version++;
    return Promise.resolve(true);
  });
  search();
  await screen.findByText(/未能核实草稿版本/);
  expect(screen.queryByLabelText("代码预览")).toBeNull();
  expect(preview).not.toHaveBeenCalled();
});

it("BOM、独立 CR、CRLF 和无末换行按原始 UTF-16 坐标交付", () => {
  const text = "\uFEFFsearch\r🧭search\r\nsearch";
  expect(location(a, "search", text)?.range.start).toEqual({
    line: 0,
    character: 1,
  });
  expect(location({ ...a, line: 2, column: 3 }, "search", text)?.range).toEqual(
    {
      start: { line: 0, character: 10 },
      end: { line: 0, character: 16 },
    },
  );
  expect(location({ ...a, line: 3 }, "search", text)?.range.start).toEqual({
    line: 1,
    character: 0,
  });
  expect(location({ ...a, line: 4 }, "search", text)).toBeNull();
});

it("正文首次只发主根路径，按清单逐份读取，保留文件名字面值并隔离导航和撤权", async () => {
  const calls: Record<string, unknown>[] = [];
  const scope = navigationScope(<T,>(_cmd: string, args?: unknown) => {
    const input = (args as { input: Record<string, unknown> }).input;
    calls.push(input);
    return Promise.resolve(
      (input.op === "bind"
        ? { root, session: "one", related: ["D:/related"] }
        : input.op === "text" && input.id === "id"
          ? { needDraft: root + "/100%#real.md", offset: 0 }
          : input.op === "text" && input.id === "outside"
            ? { needDraft: "D:/related/missing.java", offset: 0 }
            : { items: [], done: false, partial: false }) as T,
    );
  });
  let version = 1;
  const read = vi.fn((project: string) => [
    {
      path: project + "/100%#real.md",
      text: "notes",
      docId: "md",
      bufferVersion: version,
    },
    {
      path: project + "/empty.txt",
      text: "",
      docId: "empty",
      bufferVersion: 3,
    },
    {
      path: "D:/related/missing.java",
      text: "private",
      docId: "other",
      bufferVersion: 1,
    },
  ]);
  scope.provideDrafts(read);
  scope.select({ project: root, root, related: ["D:/related"] });
  await vi.waitFor(() => expect(scope.getSnapshot()).toBeTruthy());
  const grant = scope.getSnapshot()!;
  const form = { query: "notes", folder: "", extensions: "", exclude: "" };
  await grant.textPage("id", form);
  await grant.textPage("id", undefined, 32);
  expect(read).toHaveBeenCalledWith(root);
  expect(calls.map((c) => c.op)).toEqual([
    "bind",
    "text",
    "textPage",
    "textPage",
  ]);
  expect(calls[1]).toMatchObject({
    root,
    session: "one",
    draftPaths: [root + "/100%#real.md", root + "/empty.txt"],
  });
  expect(calls[1]).not.toHaveProperty("drafts");
  expect(calls[2]?.draft).toEqual({
    path: root + "/100%#real.md",
    text: "notes",
  });
  expect(calls[3]).not.toHaveProperty("draft");
  expect(calls[3]?.offset).toBe(32);
  version++;
  expect(await grant.textConfirm("id", a)).toBe(false);
  expect(calls.at(-1)?.op).toBe("textClose");
  await expect(grant.textPage("outside", form)).rejects.toThrow();
  expect(JSON.stringify(calls)).not.toContain("private");
  await grant.textPage("id2", form);
  grant.cancel();
  expect(calls.some((c) => c.op === "textClose" && c.id === "id2")).toBe(true);
  scope.select();
  await expect(grant.textPage("id3", form)).rejects.toThrow();
  expect(calls.some((c) => c.id === "id3")).toBe(false);
});

it("实际全文输入保留粘贴的换行、长字面量、输入法和行内移动", async () => {
  const { search, grant, openPath } = setup([]);
  const word = "用户🧭".repeat(1024);
  const field = search(word + "\r\nnext");
  expect(field).toHaveValue(word + "\nnext");
  expect(field).toHaveFocus();
  expect(fireEvent.keyDown(field, { key: "Enter", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(field, { key: "Enter", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(field, { key: "ArrowUp" })).toBe(true);
  await waitFor(() => expect(grant.textPage).toHaveBeenCalledWith(
    expect.any(String), expect.objectContaining({ query: word + "\nnext", regex: false }),
  ));
  expect(openPath).not.toHaveBeenCalled();
});

it("跨行回点复核起止位置，预览和正式打开使用完整原文坐标", async () => {
  const prefix = "\uFEFFbegin\r\n🧭 ";
  const matched = "start\r\n二\rend🧭";
  const text = prefix + matched + "!";
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  const row = {
    ...b, endLine: 4, endColumn: 6, hitByte: bytes(prefix), endByte: bytes(prefix + matched),
    proof: "full", matched, snippet: matched, snippetOffset: 0,
  };
  const { grant, search, openPath } = setup([row], undefined, chunks(text));
  const field = search("start\n二\nend🧭");
  const preview = await screen.findByLabelText("代码预览");
  expect([...preview.querySelectorAll("mark")].map((m) => m.textContent)).toEqual([
    "start", "二", "end🧭",
  ]);
  expect(location({ ...row, proof: undefined }, matched, text)).toBeNull();
  expect(location({ ...row, endColumn: 5 }, matched, text)).toBeNull();
  expect(location({ ...row, endLine: 3 }, matched, text)).toBeNull();
  const receive = vi.fn(() => true);
  const stop = receiveLocation(grant as unknown as Grant, receive);
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
  expect(receive).toHaveBeenCalledWith({
    path: b.path, text, range: {
      start: { line: 1, character: 3 }, end: { line: 2, character: 7 },
    },
  });
  expect(grant.textConfirm).toHaveBeenCalledWith(expect.any(String), row);
  stop();
});

it("同文件按新行号重新挂载时，只有新视图接收全文命中", async () => {
  const { grant, search, openPath } = setup([b]);
  const field = search();
  await screen.findByRole("option");
  const ticket = grant as unknown as Grant;
  const oldView = vi.fn(() => true);
  const newView = vi.fn(() => true);
  const detach = receiveLocation(ticket, oldView);
  let stop: (() => void) | undefined;
  openPath.mockImplementation((_project, _path, _line, valid, opened) => {
    if (!valid?.()) return Promise.resolve(false);
    // Opening a file tab updates the panel store synchronously. React commits
    // its new path:line key after the store invokes the acceptance callback.
    queueMicrotask(() => {
      detach();
      stop = receiveLocation(ticket, newView);
    });
    opened?.();
    return Promise.resolve(true);
  });
  try {
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(newView).toHaveBeenCalledTimes(1));
    expect(oldView).not.toHaveBeenCalled();
    expect(newView).toHaveBeenCalledWith(expect.objectContaining({ path: b.path }));
  } finally {
    detach();
    stop?.();
  }
});

it.each([2048, 2049])("按 %i 个 UTF-8 字节查找，显示前缀并选中完整文字", async (size) => {
  const word = "界".repeat(682) + (size === 2048 ? "ab" : "abc");
  expect(new TextEncoder().encode(word)).toHaveLength(size);
  const prefix = word.slice(0, 85);
  const row = {
    ...a, matched: prefix, matchedTruncated: true, snippet: prefix, snippetOffset: 0,
    endColumn: word.length + 1, hitByte: 0, endByte: size, proof: "signed",
  };
  const { grant, search } = setup([row], undefined, chunks(word));
  const field = search(word);
  const preview = await screen.findByLabelText("代码预览");
  expect(field).toHaveValue(word);
  expect(screen.getByLabelText("仅显示匹配前缀")).toBeTruthy();
  const mark = preview.querySelector("mark")!.textContent;
  if (size === 2048) expect(mark).toBe(word);
  else expect(mark).toMatch(/^界+…界+abc$/);
  const receive = vi.fn(() => true);
  const stop = receiveLocation(grant as unknown as Grant, receive);
  try {
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(receive).toHaveBeenCalledWith({
      path: a.path, text: word, range: {
        start: { line: 0, character: 0 }, end: { line: 0, character: word.length },
      },
    }));
  } finally {
    stop();
  }
});

it("正文空页在下一轮继续，首个结果后仍让出渲染时间", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { grant, search } = setup();
    grant.textPage
      .mockResolvedValueOnce({ items: [], done: false, partial: false })
      .mockResolvedValueOnce({ items: [a], done: false, partial: false })
      .mockResolvedValueOnce({ items: [b], done: true, partial: false });
    search();
    await act(async () => { await Promise.resolve(); });
    const advance = async (ms: number) => {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    };
    await advance(149);
    expect(grant.textPage).not.toHaveBeenCalled();
    await advance(2);
    expect(grant.textPage).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await advance(9);
    expect(grant.textPage).toHaveBeenCalledTimes(2);
    await advance(3);
    expect(screen.getAllByRole("option")).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
it("源码编辑器 Ctrl+Shift+F 带入明确的多行选区，不追加聊天引用", async () => {
  const { EditorView } = await import("@codemirror/view");
  const { draft } = setup();
  const view = new EditorView({
    parent: document.body,
    doc: "a中文\nfind()z",
    extensions: EditorView.updateListener.of(update => {
      if (update.selectionSet) editorFocusChanged(update.view, update.transactions.some(tr => tr.isUserEvent("select")));
    }),
  });
  view.scrollDOM.dataset.codeScroll = "";
  try {
    view.focus();
    view.dispatch({ selection: { anchor: 1, head: 10 }, userEvent: "select" });
    fireEvent.keyDown(view.contentDOM, { key: "f", code: "KeyF", ctrlKey: true, shiftKey: true });
    const field = screen.getByLabelText<HTMLTextAreaElement>("搜索内容");
    expect(field.value).toBe("中文\nfind()");
    expect(draft.put).not.toHaveBeenCalled();
  } finally {
    view.destroy();
  }
});

it("文件类型随目录按需展开，收起时仍显示生效的过滤条件", () => {
  const { enter } = setup();
  enter();
  expect(screen.queryByLabelText("文件类型")).toBeNull();
  fireEvent.click(screen.getByLabelText("筛选目录"));
  fireEvent.change(screen.getByLabelText("文件类型"), { target: { value: "*.java" } });
  fireEvent.click(screen.getByLabelText("筛选目录"));
  expect(screen.queryByLabelText("文件类型")).toBeNull();
  expect(screen.getByText(/文件类型 .*java/)).toBeTruthy();
});

it("跳转恢复的高亮不作为用户输入带入全文搜索", async () => {
  const { EditorView } = await import("@codemirror/view");
  setup();
  const view = new EditorView({ parent: document.body, doc: "middle()" });
  view.scrollDOM.dataset.codeScroll = "";
  try {
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 6 } });
    fireEvent.keyDown(view.contentDOM, { key: "f", code: "KeyF", ctrlKey: true, shiftKey: true });
    expect(screen.getByLabelText<HTMLTextAreaElement>("搜索内容").value).toBe("");
  } finally {
    view.destroy();
  }
});

it("搜索输入右端保留匹配开关，清空多行后继续输入且不重置选项", () => {
  const { search, draft } = setup();
  const field = search("中文\nsecond");
  const group = screen.getByRole("search", { name: "搜索内容与匹配方式" });
  expect(group.contains(field)).toBe(true);
  for (const name of ["区分大小写", "全字匹配", "正则表达式"]) {
    const button = screen.getByRole("button", { name });
    expect(group.contains(button)).toBe(true);
    expect(button.getAttribute("data-hint")).toBe(name);
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe(String(name !== "区分大小写"));
  }
  expect(group.contains(screen.getByLabelText("筛选目录"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "清空搜索内容" }));
  expect(document.activeElement).toBe(field);
  expect(screen.getByLabelText<HTMLTextAreaElement>("搜索内容").value).toBe("");
  expect(screen.getByLabelText("区分大小写").getAttribute("aria-pressed")).toBe("false");
  expect(draft.put).not.toHaveBeenCalled();
});
