// @vitest-environment jsdom
import "./searchTiming.ts";
import { fixture, DocumentAnnotationContext, searchShortcuts } from "./contextFixture.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { GlobalSearch } from "../../../../src/plugins/documents/search/GlobalSearch.tsx";
import { Feedback } from "../../../../src/shared/ui/feedback.ts";
import { navigationPreference } from "../../../../src/shared/navigationPreference.ts";
import {
  distinct,
  recentRows,
  type Row,
} from "../../../../src/plugins/documents/search/globalRows.ts";
import type { DocumentsService } from "../../../../src/plugins/documents/service.ts";

const root = "D:/demo",
  file = root + "/Api.java";
const symbol: Row = {
  name: "Api",
  path: file,
  kind: "interface",
  line: 1,
  epoch: 7,
  range: { start: { line: 0, character: 10 }, end: { line: 0, character: 13 } },
};
const open = () => {
  for (let i = 0; i < 2; i++) {
    fireEvent.keyDown(window, { key: "Shift" });
    fireEvent.keyUp(window, { key: "Shift" });
  }
  return screen.getByRole("searchbox");
};
const type = (value: string) =>
  fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
const enter = () =>
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
const result = (items: Row[]) => ({ items, complete: true });
const entries = [{ path: file, relativePath: "Api.java", directory: false }];
const found = { entries, next: 1, more: false, done: true, notice: null };
function setup(keys?: ReturnType<typeof searchShortcuts>, shortcutScope?: () => object | undefined) {
  let active = true;
  const openPath = vi.fn(() => Promise.resolve(true)),
    openFileTree = vi.fn();
  const page = vi.fn(() => Promise.resolve(found));
  const preview = vi.fn(() => Promise.resolve(({
    kind: "text",
    content: "interface Api {}",
  })));
  const grant = {
    root,
    id: "s1",
    current: () => active,
    cancel: vi.fn(),
    invalidate: vi.fn(),
    confirm: vi.fn(() => Promise.resolve(true)),
    location: vi.fn(() => Promise.resolve(file)),
    symbols: vi.fn(() => Promise.resolve(result([symbol]))),
  };
  const documents = {
    codeNavigation: grant,
    preview,
    isActive: () => active,
    watch: () => Promise.resolve(() => {}),
    openFileSearch: () => Promise.resolve(({ page, close: async () => {} })),
    textWindow: vi.fn(() => Promise.resolve(({
      version: "v1",
      content: btoa("interface Api {}"),
      bytes: 16,
      dirty: false,
    }))),
  } as unknown as DocumentsService;
  const draft = fixture(root);
  render(
    <DocumentAnnotationContext.Provider value={draft.editor}>
      <GlobalSearch
        root={root}
        documents={documents}
        shortcutScope={shortcutScope ?? (() => documents)}
        navigation={{ openPath, openFileTree }}
        current={() => active}
        recentFiles={[file, "D:/other/hidden.java"]}
        changedFiles={["Api.java", "src/Other.ts", "../secret"]}
      />
    </DocumentAnnotationContext.Provider>,
    { wrapper: keys?.wrapper },
  );
  return {
    openPath,
    openFileTree,
    preview,
    page,
    grant,
    draft,
    documents,
    revoke: () => {
      active = false;
    },
  };
}
afterEach(() => {
  cleanup();
  localStorage.removeItem("aaw-desktop/global-search-preview");
  vi.restoreAllMocks();
});
it.each([false, true])("没有可见文件面板时搜索不拦截，焦点留在聊天框，快捷键服务=%s", (managed) => {
  const keys = managed ? searchShortcuts() : undefined;
  let surface: object | undefined;
  setup(keys, () => surface);
  const chat = document.createElement("textarea");
  document.body.append(chat);
  try {
    chat.focus();
    const find = { key: "f", code: "KeyF", shiftKey: true, ctrlKey: true };
    const shift = () => {
      fireEvent.keyDown(chat, { key: "Shift" });
      fireEvent.keyUp(chat, { key: "Shift" });
    };
    expect(fireEvent.keyDown(chat, find)).toBe(true);
    shift(); shift();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(chat).toHaveFocus();
    surface = {};
    fireEvent.compositionStart(chat);
    shift(); shift();
    expect(fireEvent.keyDown(chat, find)).toBe(true);
    fireEvent.compositionEnd(chat);
    for (const excluded of ["terminal-panel", "browser-panel"]) {
      chat.dataset.testid = excluded;
      shift(); shift();
      expect(fireEvent.keyDown(chat, find)).toBe(true);
      delete chat.dataset.testid;
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    shift();
    surface = {};
    shift();
    expect(screen.queryByRole("dialog")).toBeNull();
    shift();
    expect(screen.getByRole("searchbox")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const rebound = { key: "j", code: "KeyJ", altKey: true, shiftKey: true };
    if (keys) act(() => keys.service.update("global.projectSearch", ["Alt+Shift+J"]));
    surface = undefined;
    expect(fireEvent.keyDown(chat, keys ? rebound : find)).toBe(true);
    surface = {};
    expect(fireEvent.keyDown(chat, keys ? rebound : find)).toBe(false);
    expect(screen.getByLabelText("搜索内容")).toHaveFocus();
  } finally {
    chat.remove();
  }
});
it.each([
  [root, "off", "请在设置 → 代码智能中开启功能，再搜索项目内容。"],
  [root, "unavailable", "请在设置 → 代码智能中开启功能，再搜索项目内容。"],
  [root, "on", "当前工作区尚未授权，暂时无法搜索项目内容。"],
  ["//aaw-remote/test/project", "off", "远程项目仅支持文件名搜索。"],
] as const)("未获正文搜索权限时只提示原因 %s %s", (project, preference, message) => {
  const keys = searchShortcuts();
  vi.spyOn(navigationPreference, "read").mockReturnValue(preference);
  const optIn = vi.spyOn(navigationPreference, "set");
  const notify = vi.fn();
  const read = vi.fn();
  const documents = { preview: read, openFileSearch: read, textWindow: read } as unknown as DocumentsService;
  let visible = false;
  render(
    <Feedback.Provider value={notify}>
      <textarea aria-label="聊天" />
      <GlobalSearch root={project} documents={documents} shortcutScope={() => visible ? documents : undefined}
        navigation={{ openPath: vi.fn(), openFileTree: vi.fn() }} current={() => true} />
    </Feedback.Provider>,
    { wrapper: keys.wrapper },
  );
  const chat = screen.getByLabelText("聊天");
  chat.focus();
  const find = { key: "f", code: "KeyF", shiftKey: true, ctrlKey: true };
  expect(fireEvent.keyDown(chat, find)).toBe(true);
  visible = true;
  fireEvent.compositionStart(chat);
  expect(fireEvent.keyDown(chat, find)).toBe(true);
  fireEvent.compositionEnd(chat);
  for (const excluded of ["terminal-panel", "browser-panel"]) {
    chat.dataset.testid = excluded;
    expect(fireEvent.keyDown(chat, find)).toBe(true);
    delete chat.dataset.testid;
  }
  chat.setAttribute("aria-modal", "true");
  expect(fireEvent.keyDown(chat, find)).toBe(true);
  chat.removeAttribute("aria-modal");
  expect(notify).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(chat, find)).toBe(false);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message }));
  act(() => keys.service.update("global.projectSearch", ["Alt+Shift+J"]));
  expect(fireEvent.keyDown(chat, find)).toBe(true);
  expect(fireEvent.keyDown(chat, { key: "j", code: "KeyJ", altKey: true, shiftKey: true })).toBe(false);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(chat).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(optIn).not.toHaveBeenCalled();
});
it("双 Shift 显示六分类、当前工作区、去重的最近与会话文件，无预热", () => {
  const { preview, page, grant } = setup();
  const field = open();
  expect(document.activeElement).toBe(field);
  for (const tab of ["全部", "类", "文件", "符号", "接口", "操作"])
    expect(screen.getByRole("button", { name: tab })).toBeTruthy();
  expect(screen.getByText(/当前工作区/)).toBeTruthy();
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(screen.getByRole("option", { name: /Other.ts.*src/ })).toBeTruthy();
  expect(screen.getByText("Api.java")).toBeTruthy();
  expect(screen.getByText("本会话修改")).toBeTruthy();
  expect(preview).not.toHaveBeenCalled();
  expect(page).not.toHaveBeenCalled();
  expect(grant.symbols).not.toHaveBeenCalled();
});
it("迟到的文件不抢已选符号，Enter 确认目标，查询记录在输入历史", async () => {
  const { grant, page, openPath } = setup();
  let finish!: (r: typeof found) => void;
  page.mockImplementationOnce(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  open();
  type("Api");
  const selected = await screen.findByText(/^Api · interface/);
  await act(() => Promise.resolve(finish(found)));
  expect(selected.closest("button")?.getAttribute("aria-selected")).toEqual(
    "true",
  );
  enter();
  await waitFor(() =>
    expect(openPath).toHaveBeenCalledWith(
      root,
      file,
      1,
      expect.any(Function),
      expect.any(Function),
    ),
  );
  expect(grant.confirm).toHaveBeenCalledWith(file, 7);
  open();
  fireEvent.click(screen.getByLabelText("最近查询"));
  expect(screen.getByRole("option").textContent).toBe("Api");
  enter();
  expect(screen.getByDisplayValue("Api")).toBeTruthy();
});
it("接口只包含实际接口类型；操作使用已注册文件树与全文入口", async () => {
  const { grant, openFileTree } = setup();
  grant.symbols.mockResolvedValue(
    result([
      symbol,
      { ...symbol, name: "Impl", kind: "class", range: undefined },
    ]),
  );
  open();
  fireEvent.click(screen.getByRole("button", { name: "接口" }));
  type("Api");
  await screen.findByText(/^Api · interface/);
  expect(screen.queryByText(/^Impl ·/)).toBeNull();
  expect(screen.getByText(/HTTP 路由/)).toBeTruthy();
  type(">文件树");
  enter();
  expect(openFileTree).toHaveBeenCalledWith(root);
  open();
  type(">查找");
  enter();
  expect(screen.getByLabelText("搜索内容")).toBeTruthy();
});
it("范围键保留同名重载，不用行号猜测；不同大小写 Windows 文件去重", () => {
  const overload = {
    ...symbol,
    range: {
      start: { line: 0, character: 20 },
      end: { line: 0, character: 23 },
    },
  };
  const unknown = { ...symbol, range: undefined };
  expect(distinct([symbol, symbol, overload, unknown, unknown])).toHaveLength(
    4,
  );
  expect(
    distinct(
      recentRows(
        root,
        [file, file.toLowerCase()],
        ["Api.java", "../bad", "D:/other/x", ".git/config"],
      ),
    ),
  ).toHaveLength(1);
});
it("撤权后延迟确认不能打开文件", async () => {
  const { grant, revoke, openPath } = setup();
  let finish!: (value: boolean) => void;
  grant.confirm.mockImplementation(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  open();
  type("@Api");
  await screen.findByText(/^Api · interface/);
  enter();
  await waitFor(() => expect(finish).toBeDefined());
  revoke();
  await act(() => Promise.resolve(finish(true)));
  expect(openPath).not.toHaveBeenCalled();
});
it("预览默认关，开启后单击不打开；重开保留偏好，文件版本改变拒绝显示", async () => {
  const { openPath, documents } = setup();
  const field = open();
  type("@Api");
  await screen.findByText(/^Api · interface/);
  fireEvent.click(screen.getByLabelText("预览搜索结果"));
  fireEvent.click(screen.getByRole("option"));
  await screen.findByText("Api", { selector: "mark" });
  expect(openPath).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Escape" });
  const reader = vi.mocked(documents.textWindow!);
  reader.mockResolvedValueOnce({
    version: "old",
    bytes: 1,
    content: btoa("x"),
    dirty: false,
    offset: 0,
    edits: [],
  });
  open();
  expect(
    screen.getByLabelText("预览搜索结果").getAttribute("aria-pressed"),
  ).toBe("true");
  await screen.findByText("此位置无法安全预览");
  expect(screen.queryByLabelText("代码预览")).toBeNull();
  fireEvent.click(screen.getByLabelText("预览搜索结果"));
});
it("文件先到且选择第二项后不因符号到达而改变，保留常规打开", async () => {
  const { page, grant, openPath } = setup();
  let finish!: (r: ReturnType<typeof result>) => void;
  const other = root + "/ApiImpl.java";
  page.mockResolvedValue({
    ...found,
    entries: [
      ...entries,
      { path: other, relativePath: "ApiImpl.java", directory: false },
    ],
  });
  grant.symbols.mockImplementationOnce(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  const field = open();
  type("Api");
  await screen.findByText("ApiImpl.java");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  await waitFor(() => expect(finish).toBeDefined());
  await act(() => Promise.resolve(finish(result([symbol]))));
  expect(
    screen
      .getByText("ApiImpl.java")
      .closest("button")
      ?.getAttribute("aria-selected"),
  ).toBe("true");
  enter();
  await waitFor(() =>
    expect(openPath).toHaveBeenCalledWith(
      root,
      other,
      undefined,
      expect.any(Function),
      undefined,
    ),
  );
});
it("仅空白差异的同词重查不丢结果，Ctrl+Tab 切类目标，撤销范围不打开最近文件", async () => {
  const { grant, openPath } = setup();
  const field = open();
  type("Api");
  await screen.findByText(/^Api · interface/);
  type("Api ");
  await screen.findByText(/^Api · interface/);
  fireEvent.keyDown(field, { key: "Tab", ctrlKey: true });
  expect(
    screen.getByRole("button", { name: "类" }).getAttribute("aria-pressed"),
  ).toBe("true");
  await screen.findByText(/^Api · interface/);
  fireEvent.click(screen.getByRole("button", { name: "全部" }));
  type("");
  grant.location.mockResolvedValue("D:/other/Api.java");
  enter();
  await screen.findByText(/文件已移动/);
  expect(openPath).not.toHaveBeenCalled();
});
it("切换会话后旧确认不打开，新会话不能看到旧查询和变更", async () => {
  const first = setup();
  let finish!: (v: boolean) => void;
  first.grant.confirm.mockImplementation(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  open();
  type("@Api");
  await screen.findByText(/^Api · interface/);
  enter();
  await waitFor(() => expect(finish).toBeDefined());
  first.revoke();
  cleanup();
  localStorage.removeItem("aaw-desktop/global-search-preview");
  const openPath = vi.fn();
  const docs = {
    ...first.documents,
    codeNavigation: { ...first.grant, id: "s2", current: () => true },
  } as unknown as DocumentsService;
  render(
    <GlobalSearch
      root={root}
      documents={docs}
      shortcutScope={() => docs}
      navigation={{ openPath, openFileTree: vi.fn() }}
      current={() => true}
      changedFiles={["feature/New.ts"]}
    />,
  );
  open();
  await act(() => Promise.resolve(finish(true)));
  expect(first.openPath).not.toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
  expect(screen.queryByRole("option", { name: /Other.ts.*src/ })).toBeNull();
  expect(screen.getByRole("option", { name: /New.ts.*feature/ })).toBeTruthy();
  expect(screen.queryByLabelText("最近查询")).toBeNull();
});

it("缺少文件版本时不读盘预览，持久偏好不含搜索词或路径", async () => {
  const { documents, preview } = setup();
  vi.mocked(documents.textWindow!).mockResolvedValue(null);
  open();
  fireEvent.click(screen.getByLabelText("预览搜索结果"));
  await screen.findByText("此位置无法安全预览");
  expect(preview).not.toHaveBeenCalled();
  expect(localStorage.getItem("aaw-desktop/global-search-preview")).toBe("1");
});
it.each([["接口", "interface"], ["类", "class"]])("%s 首页只有方法时继续翻到唯一的第 151 条", async (tab, kind) => {
  const { grant } = setup();
  grant.symbols.mockResolvedValue({
    ...result(
      Array.from({ length: 150 }, (_, i) => ({
        ...symbol,
        kind: "method",
        name: "ApiMethod" + i,
      })),
    ),
    ...{ offset: 0, total: 151, ticket: 3, epoch: 7 },
  });
  const symbolsPage = vi.fn(() => Promise.resolve(({
    ...result([{ ...symbol, kind }]),
    offset: 150,
    total: 151,
    ticket: 3,
    epoch: 7,
  })));
  Object.assign(grant, { symbolsPage });
  open();
  fireEvent.click(screen.getByRole("button", { name: tab }));
  type("Api");
  await screen.findByText(/当前页没有此类结果/);
  expect(screen.queryByText("未找到匹配项")).toBeNull();
  fireEvent.click(screen.getByText("下一页"));
  await screen.findByText(new RegExp("^Api · " + kind));
  expect(symbolsPage).toHaveBeenCalledWith("Api", expect.anything(), 150);
});
const httpRow: Row = {
  ...symbol,
  name: "GET /demo",
  kind: "HTTP",
  route: { direction: "definition", uncertain: false },
};
it("接口路由区分方法、模块、调用和不确定候选，切回类型不串页", async () => {
  const { grant } = setup();
  const routeSearch = vi.fn(() => Promise.resolve(({
    routeReason: "dynamic route or method",
    complete: false,
    items: [
      httpRow,
      httpRow,
      { ...httpRow, name: "POST /demo" },
      { ...httpRow, path: root + "/sub/Api.java" },
      {
        ...httpRow,
        name: "ANY /demo",
        route: { direction: "call", uncertain: true },
      },
    ],
  })));
  Object.assign(grant, { routeSearch });
  open();
  fireEvent.click(screen.getByRole("button", { name: "接口" }));
  type("/demo");
  expect(await screen.findByText(/Web 调用 · 不确定候选/)).toBeTruthy();
  expect(screen.getAllByText(/Java 定义/)).toHaveLength(3);
  expect(
    screen.getByText(/接口覆盖不完整，包含动态路径或不确定方法/),
  ).toBeTruthy();
  expect(routeSearch).toHaveBeenCalledWith("/demo");
  expect(grant.symbols).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "接口类型" }));
  expect(screen.queryByText(/Web 调用/)).toBeNull();
  await waitFor(() => expect(grant.symbols).toHaveBeenCalled());
});
it("路由续页后 Enter 打开已复核文件", async () => {
  const { grant, openPath } = setup();
  const routePage = vi.fn(() => Promise.resolve(({
    ...result([httpRow]),
    offset: 150,
    total: 151,
  })));
  Object.assign(grant, {
    routeSearch: () => Promise.resolve(({
      ...result(
        Array.from({ length: 150 }, (_, i) => ({
          ...httpRow,
          name: "GET /demo/" + i,
        })),
      ),
      offset: 0,
      total: 151,
      ticket: 1,
      epoch: 7,
    })),
    routePage,
  });
  open();
  fireEvent.click(screen.getByRole("button", { name: "接口" }));
  type("GET /demo");
  fireEvent.click(await screen.findByText("下一页"));
  await screen.findByText(/接口 151/);
  expect(routePage).toHaveBeenCalledWith(
    "GET /demo",
    expect.objectContaining({ ticket: 1 }),
    150,
  );
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  await waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
  expect(grant.confirm).toHaveBeenCalledWith(file, 7);
});
it("撤权或版本变化不允许打开路由", async () => {
  const { grant, openPath } = setup();
  Object.assign(grant, { routeSearch: () => Promise.resolve(result([httpRow])) });
  grant.confirm.mockResolvedValue(false);
  open();
  fireEvent.click(screen.getByRole("button", { name: "接口" }));
  type("GET");
  await screen.findByText(/Java 定义/);
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  await screen.findByText(/无法核实接口位置/);
  expect(openPath).not.toHaveBeenCalled();
});

it("路由 IPC 拒绝取消后的返回、错票页和切换会话后的旧页", async () => {
  const { navigationForGrant } =
    await import("../../../../src/plugins/host/filesystem/codeNavigation.ts");
  let current = true;
  const grant = navigationForGrant(
    root,
    "S1",
    () => current,
    <T,>() =>
      Promise.resolve(({ epoch: 7, ticket: 2, offset: 150, items: [], complete: false }) as T),
  );
  const pending = grant.routeSearch("/demo");
  grant.cancel();
  await expect(pending).rejects.toThrow("失效");
  await expect(
    grant.routePage("/demo", { epoch: 7, ticket: 1 }, 150),
  ).rejects.toThrow("失效");
  const turn = grant.routePage("/demo", { epoch: 7, ticket: 2 }, 150);
  current = false;
  await expect(turn).rejects.toThrow("失效");
});
it("全局搜索仅按钮引用，旧快捷键不会追加源码", async () => {
  const keys = searchShortcuts();
  const { draft, openPath } = setup(keys);
  const input = open();
  fireEvent.click(screen.getByRole("button", { name: "符号" }));
  type("Api");
  const button = await screen.findByText(/加入当前会话/);
  expect(button.textContent?.trim()).toBe("＋ 加入当前会话");
  expect(fireEvent.keyDown(input, { key: "Enter", ctrlKey: true })).toBe(true);
  expect(draft.put).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(draft.put).toHaveBeenCalledTimes(1));
  expect(openPath).not.toHaveBeenCalled();
});

it("符号加号只追加已复核的位置，不切换标签", async () => {
  const { draft, openPath } = setup();
  open();
  fireEvent.click(screen.getByRole("button", { name: "符号" }));
  type("Api");
  fireEvent.click(await screen.findByText(/加入当前会话/));
  await waitFor(() =>
    expect(draft.put).toHaveBeenCalledWith(draft.editor.activeScope!(root), [
      expect.objectContaining({ quote: "Api", path: file, offset: 10 }),
    ]),
  );
  expect(openPath).not.toHaveBeenCalled();
});
it("文件只交给相同草稿的输入框，不能投递给其他会话", async () => {
  const { draft, openPath } = setup();
  const current = document.createElement("div"),
    other = document.createElement("div");
  other.dataset.workspaceFileDrop = "other";
  current.dataset.workspaceFileDrop = draft.editor.activeScope!(root);
  const received = vi.fn(),
    wrong = vi.fn();
  const attach = (el: HTMLElement, receive: (value: string) => void) => {
    el.getClientRects = () => [{}] as unknown as DOMRectList;
    el.addEventListener("drop", (event) => {
      event.preventDefault();
      receive(event.dataTransfer!.getData("application/x-aaw-workspace-file"));
    });
    document.body.append(el);
  };
  attach(other, wrong);
  attach(current, received);
  vi.stubGlobal(
    "DataTransfer",
    class extends Map<string, string> {
      setData = this.set.bind(this);
      getData = this.get.bind(this);
    },
  );
  vi.stubGlobal(
    "DragEvent",
    class extends Event {
      constructor(name: string, options: DragEventInit) {
        super(name, options);
        Object.assign(this, { dataTransfer: options.dataTransfer });
      }
    },
  );
  try {
    open();
    fireEvent.click(await screen.findByText(/加入当前会话/));
    await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(received.mock.calls[0]![0]))).toEqual({
      type: "file",
      path: file,
      name: "Api.java",
    });
    expect(wrong).not.toHaveBeenCalled();
    expect(openPath).not.toHaveBeenCalled();
  } finally {
    current.remove();
    other.remove();
    vi.unstubAllGlobals();
  }
});
it("切换会话后拒绝旧符号核验", async () => {
  const { draft, grant } = setup();
  open();
  fireEvent.click(screen.getByRole("button", { name: "符号" }));
  type("Api");
  const button = await screen.findByText(/加入当前会话/);
  let done!: () => void;
  grant.confirm.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        done = () => resolve(true);
      }),
  );
  fireEvent.click(button);
  act(() => draft.session.setState({ activeSessionId: "two" }));
  await act(() => Promise.resolve(done()));
  expect(draft.put).not.toHaveBeenCalled();
});

it("改绑全文搜索不抢对话框删词和编辑器撤销，非文本焦点仍可使用", () => {
  const keys = searchShortcuts();
  keys.service.update("global.projectSearch", ["Ctrl+Backspace", "Ctrl+Z"]);
  setup(keys);
  render(
    <>
      <textarea aria-label="消息草稿" />
      <div contentEditable role="textbox" aria-label="编辑器" />
      <button type="button">非文本区域</button>
    </>,
  );
  const remove = { key: "Backspace", ctrlKey: true };
  for (const name of ["消息草稿", "编辑器"]) {
    const box = screen.getByRole("textbox", { name });
    box.focus();
    expect(fireEvent.keyDown(box, remove)).toBe(true);
    expect(fireEvent.keyDown(box, { key: "z", ctrlKey: true })).toBe(true);
    expect(box).toHaveFocus();
    expect(screen.queryByLabelText("搜索内容")).toBeNull();
  }
  const button = screen.getByRole("button", { name: "非文本区域" });
  button.focus();
  fireEvent.keyDown(button, remove);
  expect(screen.getByLabelText("搜索内容")).toHaveFocus();
});

it("全局搜索保留双向切页，冲突绑定不会把当前结果加入草稿", async () => {
  const keys = searchShortcuts();
  const { draft, openPath } = setup(keys);
  const input = open();
  type("Api");
  await screen.findByText(/^Api · interface/);
  fireEvent.keyDown(input, { key: "Tab", ctrlKey: true });
  expect(screen.getByRole("button", { name: "类" })).toHaveAttribute("aria-pressed", "true");
  await screen.findByText(/^Api · interface/);
  expect(screen.getByText(/加入当前会话/).textContent?.trim()).toBe("＋ 加入当前会话");
  fireEvent.keyDown(input, { key: "Tab", ctrlKey: true, shiftKey: true });
  expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
  await screen.findByText(/^Api · interface/);
  act(() => keys.service.update("global.projectSearch", ["Ctrl+Shift+Tab"], true));
  fireEvent.keyDown(input, { key: "Tab", ctrlKey: true, shiftKey: true });
  expect(screen.getByRole("button", { name: "操作" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByLabelText("搜索内容")).toBeNull();
  expect(draft.put).not.toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
});

it("切换会话中不追加旧选区，切换完成后只能主动点击引用", async () => {
  const keys = searchShortcuts();
  const { draft, openPath } = setup(keys);
  const input = open();
  fireEvent.click(screen.getByRole("button", { name: "符号" }));
  type("Api");
  await screen.findByText(/加入当前会话/);
  const key = { key: "Enter", ctrlKey: true };
  act(() => draft.session.setState({ openingSessionId: "two" }));
  expect(screen.queryByText(/加入当前会话/)).toBeNull();
  fireEvent.keyDown(input, key);
  expect(screen.queryByLabelText("搜索内容")).toBeNull();
  expect(draft.put).not.toHaveBeenCalled();
  act(() => draft.session.setState({ openingSessionId: null, activeSessionId: "two" }));
  fireEvent.keyDown(input, key);
  expect(draft.put).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText(/加入当前会话/));
  await waitFor(() =>
    expect(draft.put).toHaveBeenCalledWith(draft.editor.activeScope!(root), [
      expect.objectContaining({ quote: "Api", path: file }),
    ]),
  );
  expect(draft.put).toHaveBeenCalledTimes(1);
  expect(openPath).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("搜索内容")).toBeNull();
});

it("项目全文搜索改绑同时控制切换和重新聚焦，清除后默认键也失效", () => {
  const keys = searchShortcuts();
  setup(keys);
  const input = open();
  const key = { key: "f", code: "KeyF", ctrlKey: true, shiftKey: true };
  const next = { key: "f", altKey: true, shiftKey: true };
  act(() => keys.service.update("global.projectSearch", ["Alt+Shift+F"]));
  expect(fireEvent.keyDown(input, key)).toBe(true);
  expect(fireEvent.keyDown(input, { ...next, isComposing: true })).toBe(true);
  expect(screen.queryByLabelText("搜索内容")).toBeNull();
  fireEvent.keyDown(input, next);
  const field = screen.getByLabelText("搜索内容");
  expect(field).toHaveFocus();
  const button = screen.getByLabelText("区分大小写");
  button.focus();
  expect(fireEvent.keyDown(button, key)).toBe(true);
  expect(button).toHaveFocus();
  fireEvent.keyDown(button, next);
  expect(field).toHaveFocus();
  act(() => keys.service.update("global.projectSearch", []));
  button.focus();
  expect(fireEvent.keyDown(button, next)).toBe(true);
  expect(fireEvent.keyDown(button, key)).toBe(true);
  expect(button).toHaveFocus();
  act(() => keys.service.update("global.projectSearch", undefined));
  fireEvent.keyDown(button, { ...key, key: "ф" });
  expect(field).toHaveFocus();
});

it("全局搜索框中 Ctrl+Shift+F 进入当前工作区全文搜索", () => {
  setup();
  const input = open();
  fireEvent.keyDown(input, {key:"F", code:"KeyF", ctrlKey:true, shiftKey:true});
  expect(screen.getByLabelText("搜索内容")).toHaveFocus();
});
it("组合输入控件失焦未送达结束事件后，普通编辑区 Ctrl+Shift+F 仍聚焦项目搜索", () => {
  setup(searchShortcuts());
  const previous = document.createElement("textarea");
  const editor = document.createElement("div");
  editor.dataset.shortcutScope = "editor";
  editor.contentEditable = "true";
  editor.tabIndex = 0;
  document.body.append(previous, editor);
  try {
    const find = { key: "F", code: "KeyF", shiftKey: true, ctrlKey: true };
    previous.focus();
    fireEvent.compositionStart(previous);
    expect(fireEvent.keyDown(previous, find)).toBe(true);
    previous.remove();
    editor.focus();
    fireEvent.keyDown(editor, find);
    expect(screen.getByLabelText("搜索内容")).toHaveFocus();
  } finally {
    previous.remove();
    editor.remove();
  }
});
it.each([false, true])("输入法只送达 Ctrl+Shift+F 松键时项目搜索可见且聚焦，文件查找栏=%s", (bar) => {
  const keys = searchShortcuts();
  setup(keys);
  const root = document.createElement("div");
  root.dataset.shortcutScope = "editor";
  const field = document.createElement(bar ? "input" : "div");
  if (bar) {
    root.setAttribute("role", "dialog");
    root.dataset.fileFind = "";
  } else {
    field.className = "cm-content";
    field.contentEditable = "true";
  }
  field.tabIndex = 0;
  root.append(field);
  document.body.append(root);
  try {
    field.focus();
    const find = { key: "F", code: "KeyF", shiftKey: true, ctrlKey: true };
    // 正常按下后即使对话框已关闭，松开也不能再次弹出。
    fireEvent.keyDown(field, find);
    expect(screen.getByLabelText("搜索内容")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    field.focus();
    fireEvent.keyUp(field, find);
    expect(screen.queryByLabelText("搜索内容")).toBeNull();
    fireEvent.keyUp(field, { ...find, shiftKey: false });
    fireEvent.keyUp(field, { ...find, isComposing: true });
    expect(screen.queryByLabelText("搜索内容")).toBeNull();
    act(() => keys.service.update("global.projectSearch", []));
    fireEvent.keyUp(field, find);
    expect(screen.queryByLabelText("搜索内容")).toBeNull();
    act(() => keys.service.update("global.projectSearch", undefined));
    fireEvent.keyUp(field, find);
    expect(screen.getByRole("dialog", { name: "项目内容搜索" })).toBeVisible();
    expect(screen.getByLabelText("搜索内容")).toHaveFocus();
  } finally {
    root.remove();
  }
});
it("紧凑搜索将分类和预览放在同一工具栏，空闲时不重复提示", () => {
  setup();
  open();
  const toolbar = screen.getByRole("toolbar", { name: "搜索分类" });
  expect(toolbar.contains(screen.getByLabelText("预览搜索结果"))).toBe(true);
  expect(toolbar.contains(screen.getByRole("button", { name: "类" }))).toBe(true);
  expect(screen.queryByText(/↑ ↓ 选择/)).toBeNull();
});

it("关闭预览时单击仅选择，双击才打开文件", async () => {
  const { openPath, preview, grant } = setup();
  grant.location.mockResolvedValue(root + "/src/Other.ts");
  open();
  const other = screen.getAllByRole("option")[1]!;
  fireEvent.click(other);
  await act(async () => { await Promise.resolve(); });
  expect(other.getAttribute("aria-selected")).toBe("true");
  expect(openPath).not.toHaveBeenCalled();
  expect(preview).not.toHaveBeenCalled();
  fireEvent.doubleClick(other);
  await waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
});
