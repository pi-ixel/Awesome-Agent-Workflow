// @vitest-environment jsdom
import { fixture, DocumentAnnotationContext } from "./contextFixture.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useStore } from "zustand";
import { it, expect, vi, afterEach } from "vitest";
import { createTestDocuments, documentFileHost } from "../../../helpers/documents.ts";
import { FilePreview } from "../../../../src/plugins/documents/ui/FilePreview.tsx";
import {
  documentTab,
  readDocumentTab,
} from "../../../../src/plugins/documents/ui/documentTabs.tsx";
import { createRightPanelStore } from "../../../../src/plugins/workbench/layout/rightPanelStore.ts";
import { webviewStorage } from "../../../../src/plugins/host/service.ts";
import { pathKey } from "../../../../src/shared/panelPaths.ts";
import {
  trailFor,
  type CodeOpener,
} from "../../../../src/plugins/documents/codeNavigation/navigationHistory.ts";
import type { Grant } from "../../../../src/plugins/documents/search/textLocation.ts";
vi.mock("../../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));
const root = "D:/demo";
const paths = ["Controller", "Service", "Impl", "Mapper"].map(
  (n) => root + "/" + n + ".java",
);
const [a, b, c, d] = paths as [string, string, string, string];
const text = (path: string) => "go(); // " + path.split("/").at(-1);
const range = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 2 },
};
const target = (path: string) => ({ path, text: text(path), range });
const dispose: (() => void)[] = [];
afterEach(() => {
  cleanup();
  dispose.splice(0).forEach((fn) => fn());
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function panels() {
  const guard = vi.fn(() => true);
  const host = createRightPanelStore(webviewStorage, {
    guard,
    pending: () => false,
    confirm: () => Promise.resolve(true),
    isActive: () => true,
    register: () => () => {},
    run: (action) => action(),
  });
  dispose.push(() => host.dispose());
  const state = () => host.store.getState();
  const panel = () => state().projects[pathKey(root)]!;
  const add = (path: string, temporary?: symbol) =>
    state().openTab(root, { ...documentTab(path, false), temporary });
  add(a);
  return { state, panel, add, guard, store: host.store };
}
it("同一授权只复用一个临时位置，正式标签、固定、编辑保护和跨会话均保留", () => {
  const { panel, state, guard, add } = panels();
  const token = Symbol();
  add(b, token);
  add(c, token);
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, c]);
  add(a, token);
  expect(panel().tabs[0]?.temporary).toBeUndefined();
  add(c, token);
  state().pinTab!(root, panel().active);
  add(d, token);
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, c, d]);
  guard.mockReturnValue(false);
  add(b, token);
  expect(panel().tabs.at(-1)?.data?.path).toBe(d);
  guard.mockReturnValue(true);
  add(b, Symbol());
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, c, d, b]);
  add(b);
  expect(panel().tabs.at(-1)?.temporary).toBeUndefined();
});
function setup(hosted?: Partial<Grant>, content = text) {
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const { state, panel, store } = panels();
  const versions = new Map(paths.map((p) => [p, "v1"]));
  let active = true;
  const resolve = vi.fn((path: string) =>
    Promise.resolve(target(paths[paths.indexOf(path) + 1] ?? a)),
  );
  const cancel = vi.fn();
  const grant = {
    ...hosted,
    root,
    id: "s1",
    current: () => active,
    location: (p: string) => Promise.resolve(p),
    resolve,
    cancel,
    invalidate: vi.fn(),
    confirm: () => Promise.resolve(true),
    candidates: () => Promise.resolve(({
      complete: false,
      items: [
        { name: "go", line: 1, kind: "method", path: c, epoch: 1, range },
      ],
    })),
  } as unknown as Grant;
  const docs = createTestDocuments({
    ...documentFileHost,
    navigationScope: undefined,
    codeNavigation: grant,
    watch: () => Promise.resolve(() => {}),
    preview: (path) => Promise.resolve(({
      kind: "text",
      content: content(path),
      bytes: content(path).length,
      mime: "text/plain",
    })),
    textWindow: (path) => Promise.resolve(({
      offset: 0,
      bytes: text(path).length,
      content: btoa(content(path)),
      version: versions.get(path) ?? "removed",
      dirty: false,
      edits: [],
    })),
  });
  dispose.push(() => docs.dispose());
  const open: CodeOpener = (path, line, temporary, valid, accepted) => {
    state().openTab(
      root,
      { ...documentTab(path, false, line), temporary },
      valid,
      accepted,
    );
    return Promise.resolve(true);
  };
  function View() {
    const tab = useStore(store, (s) =>
      s.projects[pathKey(root)]!.tabs.find(
        (t) => t.id === s.projects[pathKey(root)]!.active,
      ),
    );
    const file = readDocumentTab(tab, "file")!;
    return (
      <FilePreview
        key={file.path}
        documents={docs}
        project={root}
        path={file.path}
        line={file.line}
        openCode={open}
        onOpen={vi.fn()}
      />
    );
  }
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype,"scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  dispose.push(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype,"scrollIntoView",scroll); else Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView");
  });
  const draft = fixture(root);
  render(
    <DocumentAnnotationContext.Provider value={draft.editor}>
      <View />
    </DocumentAnnotationContext.Provider>,
  );
  const row = async (path: string) => {
    await waitFor(() =>
      expect(
        document.querySelector("[data-file-line] code")?.textContent,
      ).toEqual(text(path)),
    );
    await act(async () => {
      await Promise.resolve();
    });
    return document.querySelector("[data-file-line] code")!;
  };
  const jump = async (
    path: string,
    key = "b",
    shiftKey = false,
    altKey = false,
  ) => {
    const code = await row(path);
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const n = walker.nextNode()!;
    window.getSelection()!.setBaseAndExtent(n, 0, n, 2);
    fireEvent.keyDown(code, { key, ctrlKey: true, shiftKey, altKey });
  };
  return {
    grant,
    draft,
    resolve,
    row,
    jump,
    panel,
    versions,
    cancel,
    revoke: () => {
      active = false;
    },
  };
}
it("Controller → Service → Impl → Mapper，多步返回前进恢复位置和选区", async () => {
  const { row, jump, panel } = setup();
  await row(a);
  const body = document.querySelector<HTMLElement>("[data-code-scroll]")!;
  HTMLElement.prototype.scrollIntoView = function () {
    const scroll = this.closest<HTMLElement>("[data-code-scroll]");
    if (scroll) scroll.scrollTop = 1573;
  };
  body.scrollTop = 1545;
  body.scrollLeft = 23;
  await jump(a);
  await jump(b);
  await jump(c);
  await row(d);
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, d]);
  const arrow = (key: string) =>
    fireEvent.keyDown(document.querySelector("aside")!, { key, altKey: true });
  const flashes: string[] = [];
  const observe = new MutationObserver(records => {
    for (const record of records) for (const n of record.addedNodes)
      if (n.textContent?.includes("正在读取文件...")) flashes.push("loading");
  });
  observe.observe(document.body,{childList:true,subtree:true});
  const centered = vi.spyOn(HTMLElement.prototype,"scrollIntoView");
  for (const path of [c, b, a]) {
    arrow("ArrowLeft");
    await row(path);
    expect(window.getSelection()?.toString()).toBe("go");
  }
  const restored = document.querySelector<HTMLElement>("[data-code-scroll]")!;
  observe.disconnect();
  expect(flashes).toEqual([]);
  expect(centered.mock.contexts.filter(el => (el as HTMLElement)?.closest("[data-code-scroll]"))).toHaveLength(0);
  centered.mockRestore();
  expect(restored.scrollTop).toBe(1545);
  expect(restored.scrollLeft).toBe(23);
  expect(document.activeElement?.closest("aside")).toBeTruthy();
  arrow("ArrowRight");
  await row(b);
  fireEvent.mouseUp(document.querySelector("aside")!, { button: 4 });
  await row(c);
});
it("Ctrl+Shift+I 行下预览，Esc 不打开，显式打开才产生历史", async () => {
  const { jump, panel, grant, row } = setup();
  const devtools = vi.fn();
  document.addEventListener("keydown", devtools);
  try {
    await jump(a, "i", true);
    expect(devtools).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener("keydown", devtools);
  }
  const peek = await screen.findByLabelText("行内定义");
  expect(peek.parentElement?.previousElementSibling?.getAttribute("data-file-line")).toBe("1");
  expect(peek.textContent).toContain("Service.java");
  expect(panel().tabs).toHaveLength(1);
  expect(trailFor(grant).current).toBeUndefined();
  fireEvent.keyDown(document.querySelector("aside")!, { key: "Escape" });
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  expect(trailFor(grant).current).toBeUndefined();
  await jump(a, "i", true);
  fireEvent.click(await screen.findByText(/打开文件 ↗/));
  await row(b);
  expect(trailFor(grant).can(b, -1)).toBe(true);
});
it("部分实现即使一条也要确认，过期历史跳过，授权隔离", async () => {
  const { jump, panel, versions, row, grant } = setup();
  await jump(a);
  await jump(b, "b", false, true);
  await screen.findByRole("img", {name:"部分结果"});
  expect(panel().tabs.at(-1)?.data?.path).toBe(b);
  const candidate = screen.getByText("Impl.java · 1");
  expect(candidate.closest("button")?.textContent).toContain("Impl.java · 1");
  expect(candidate.closest("button")?.textContent).not.toContain("D:");
  fireEvent.click(candidate);
  await row(c);
  versions.set(b, "changed");
  fireEvent.keyDown(document.querySelector("aside")!, {
    key: "ArrowLeft",
    altKey: true,
  });
  await row(a);
  expect(trailFor({ ...grant, id: "s2" }).current).toBeUndefined();
});
it("撤权或取消时丢弃迟到的内联结果", async () => {
  const { resolve, jump, revoke, panel, cancel } = setup();
  let finish!: (v: ReturnType<typeof target>) => void;
  resolve.mockImplementation(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  await jump(a, "i", true);
  fireEvent.keyDown(document.querySelector("aside")!, { key: "Escape" });
  expect(cancel).toHaveBeenCalled();
  await act(() => Promise.resolve(finish(target(b))));
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  await jump(a, "i", true);
  revoke();
  await act(() => Promise.resolve(finish(target(b))));
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  expect(panel().tabs).toHaveLength(1);
});

it("目标与 Provider 提供的版本内容不一致，不能替换标签", async () => {
  const { resolve, panel, jump, grant } = setup();
  resolve.mockResolvedValue({ ...target(b), text: "obsolete" });
  await jump(a);
  await waitFor(() => expect(resolve).toHaveBeenCalled());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(panel().tabs).toHaveLength(1);
  expect(trailFor(grant).current).toBeUndefined();
});
it("历史上限 200，方向键不拦截会话输入", async () => {
  const { grant, jump, row, panel } = setup();
  await jump(a);
  await row(b);
  const input = document.createElement("textarea");
  document.body.append(input);
  expect(fireEvent.keyDown(input, { key: "ArrowLeft", altKey: true })).toBe(
    true,
  );
  expect(panel().tabs.at(-1)?.data?.path).toBe(b);
  input.remove();
  const trail = trailFor(grant);
  for (let i = 0; i < 202; i++)
    trail.visit({ path: String(i), range }, { path: String(i + 1), range });
  expect(trail.can("202", -199)).toBe(true);
  expect(trail.can("202", -200)).toBe(false);
});
it("文件结构按需读取当前文件、过滤并用 Enter 在原标签定位", async () => {
  const { grant, row, panel } = setup();
  const code = await row(a);
  const query = vi.fn(() => Promise.resolve(({
    epoch: 7,
    complete: true,
    items: [
      {
        name: "go",
        kind: "method",
        owner: "Controller",
        line: 1,
        path: a,
        range,
        epoch: 7,
      },
    ],
  })));
  grant.candidates = query;
  expect(query).not.toHaveBeenCalled();
  fireEvent.keyDown(code, { key: "F12", ctrlKey: true });
  await screen.findByText("Controller · go");
  expect(query).toHaveBeenCalledWith("documentSymbol", a, text(a), {
    line: 0,
    character: 0,
  });
  const input = screen.getByRole("searchbox", { name: "筛选文件结构" });
  fireEvent.change(input, { target: { value: "missing" } });
  await screen.findByText("没有匹配的文件结构");
  fireEvent.change(input, { target: { value: "go" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.getSelection()?.toString()).toBe("go");
  expect(panel().tabs).toHaveLength(1);
});
it("文件结构撤权后不展示迟到结果，Esc 释放请求", async () => {
  const { grant, row, revoke, cancel } = setup();
  await row(a);
  let finish!: () => void;
  grant.candidates = async () => {
    await new Promise<void>((r) => {
      finish = r;
    });
    return {
      epoch: 7,
      complete: true,
      items: [
        { name: "secret", kind: "method", line: 1, path: a, range, epoch: 7 },
      ],
    };
  };
  fireEvent.click(screen.getByRole("button", { name: "文件结构" }));
  await waitFor(() => expect(finish).toBeDefined());
  revoke();
  await act(() => Promise.resolve(finish()));
  expect(screen.queryByText("secret")).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(cancel).not.toHaveBeenCalled();
});
it("文件结构保留同名落点、排除跨根项并拒绝打开时失效的页", async () => {
  const { grant, row } = setup();
  await row(a);
  const item = {
    name: "go",
    kind: "method",
    line: 1,
    path: a,
    range,
    epoch: 7,
  };
  grant.candidates = () => Promise.resolve(({
    epoch: 7,
    complete: true,
    items: [
      item,
      {
        ...item,
        range: {
          start: { line: 0, character: 1 },
          end: { line: 0, character: 2 },
        },
      },
      { ...item, name: "outside", path: "D:/other/Bad.java" },
    ],
  }));
  fireEvent.click(screen.getByRole("button", { name: "文件结构" }));
  await screen.findByText("2 / 2 · 覆盖不完整");
  expect(screen.queryByText("outside")).toBeNull();
  grant.confirm = () => Promise.resolve(false);
  const input = screen.getByRole("searchbox", { name: "筛选文件结构" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBe("outline-1");
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText("文件结构已失效，请重新打开");
});
it("候选加号只加入当前会话", async () => {
  const { draft, jump, panel } = setup();
  await jump(a, "b", false, true);
  fireEvent.click(await screen.findByRole("button", { name: "加入当前会话 go" }));
  await waitFor(() =>
    expect(draft.put).toHaveBeenCalledWith(draft.editor.activeScope!(root), [
      expect.objectContaining({ path: c, quote: "go" }),
    ]),
  );
  expect(panel().tabs).toHaveLength(1);
});
function richFixture(
  options: {
    partial?: boolean;
    multiple?: boolean;
    exact?: boolean;
    down?: boolean;
  } = {},
) {
  const source = [
    "class Brand {",
    " void deleteBrand(Long id) {",
    "  return;",
    " }",
    "",
    " void deleteBrand(List<Long> ids) {}",
    "}",
  ].join("\n");
  const span = (line: number, character: number, end: number, last = line) => ({
    start: { line, character },
    end: { line: last, character: end },
  });
  const base = {
    path: a,
    epoch: 4,
    kind: "method",
    name: "deleteBrand",
    parentId: "brand",
    returns: "void",
  };
  const declarations = [
    {
      ...base,
      name: "Brand",
      kind: "class",
      line: 1,
      range: span(0, 6, 11),
      body: span(0, 0, 1, 6),
      symbolId: "brand",
      parentId: null,
    },
    {
      ...base,
      line: 2,
      symbolId: "one",
      signature: "deleteBrand(Long)",
      range: span(1, 6, 17),
      body: span(1, 1, 2, 3),
    },
    {
      ...base,
      line: 6,
      symbolId: "two",
      signature: "deleteBrand(List<Long>)",
      range: span(5, 6, 17),
      body: span(5, 1, 36),
    },
  ];
  const link = {
    path: b,
    name: "go",
    line: 1,
    epoch: 4,
    kind: "ImplementedBy",
    down: options.down ?? true,
    origin: span(1, 6, 17),
    range,
    exact: options.exact ?? true,
  };
  const inspectCode = vi.fn(
    (
      view: string,
      path: string,
      _source: string,
      visible?: typeof range,
    ) => {
      const items = visible
        ? options.multiple
          ? [link, { ...link, path: c }]
          : [link]
        : declarations;
      return Promise.resolve({
        view,
        epoch: 4,
        complete: !options.partial,
        items: path === a ? items : [],
      });
    },
  );
  const result = setup({ inspectCode, cancelView: vi.fn() }, (p) =>
    p === a ? source : text(p),
  );
  return {
    ...result,
    inspectCode,
    async ready() {
      await waitFor(() =>
        expect(document.querySelector("[data-code-scroll]")).toBeTruthy(),
      );
      const body = document.querySelector<HTMLElement>("[data-code-scroll]")!;
      Object.defineProperty(body, "clientHeight", { value: 300 });
      body.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
      body
        .querySelectorAll<HTMLElement>("[data-file-line]")
        .forEach((row, i) => {
          row.getBoundingClientRect = () =>
            ({ top: i * 20, bottom: i * 20 + 20 }) as DOMRect;
        });
      fireEvent.scroll(body);
      return await screen.findByRole("button", { name: /转到(接口|实现) go/ });
    },
  };
}
it("Hosted 可见范围一次查询，类名筛选重载，方法空行不误归属", async () => {
  const t = richFixture();
  await t.ready();
  expect(t.inspectCode.mock.calls.filter((c) => c[3])).toHaveLength(1);
  fireEvent.click(document.querySelector('[data-file-line="3"] code')!);
  expect(
    screen.getByRole("button", { name: "deleteBrand(Long)" }),
  ).toBeTruthy();
  fireEvent.click(document.querySelector('[data-file-line="5"]')!);
  expect(
    screen.queryByRole("button", { name: "deleteBrand(Long)" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Brand" }));
  await screen.findByText("Brand · 2 个方法");
  const field = screen.getByLabelText("筛选文件结构");
  fireEvent.change(field, { target: { value: "List<Long>" } });
  expect(screen.getByText("deleteBrand(List<Long>)")).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.getSelection()?.toString()).toBe("deleteBrand");
});
it("Hosted 只有可信唯一箭头可直接跳转", async () => {
  const t = richFixture();
  fireEvent.click(await t.ready());
  await t.row(b);
  expect(t.panel().tabs.at(-1)?.temporary).toBeTruthy();
});
it("Hosted 单条精确关系覆盖不完整也直达，提示可返回", async () => {
  const t = richFixture({partial:true});
  fireEvent.click(await t.ready());
  await t.row(b);
  await screen.findByText(/可能还有其他匹配/);
  fireEvent.click(screen.getByRole("button",{name:"返回"}));
  await waitFor(() => expect(document.querySelector("[data-file-line] code")?.textContent).toBe("class Brand {"));
  expect(screen.queryByText(/可能还有其他匹配/)).toBeNull();
});
it.each([{ partial: true, exact:false }, { multiple: true }, { exact: false, down: false }])(
  "Hosted 缺乏直达证据先列候选 %o",
  async (options) => {
    const t = richFixture(options);
    fireEvent.click(await t.ready());
    await screen.findByText("选择关联声明");
    const chooser=screen.getByRole("dialog",{name:"选择关联声明"});
    expect(chooser.classList.contains("route-popup")).toBe(true);
    expect(chooser.textContent).not.toMatch(/结果不完整|省略|关闭|omitted/);
    expect(!!chooser.querySelector('[aria-label="部分结果"]')).toBe(!!options.partial);
    expect(document.querySelector(".code-relation svg")).toBeTruthy();
    expect(t.panel().tabs).toHaveLength(1);
  },
);
it("Hosted 撤权后拒绝箭头", async () => {
  const t = richFixture();
  const arrow = await t.ready();
  t.revoke();
  fireEvent.click(arrow);
  expect(t.panel().tabs).toHaveLength(1);
});
it("Hosted 不支持时仅回退到旧文件结构，不显示推测箭头", async () => {
  const t = setup({
    inspectCode: (view) => Promise.resolve(({
      view,
      epoch: 7,
      items: [],
      unsupported: true,
      complete: false,
    })),
    cancelView: vi.fn(),
  });
  t.grant.candidates = () => Promise.resolve(({
    epoch: 7,
    complete: true,
    items: [{ path: a, range, epoch: 7, name: "go", kind: "method", line: 1 }],
  }));
  const code = await t.row(a);
  fireEvent.keyDown(code, { key: "F12", ctrlKey: true });
  await screen.findByText("go", { selector: "button span" });
  expect(screen.queryByRole("button", { name: /转到实现/ })).toBeNull();
});
it("Hosted 调用返回错视图或失效代次时不交付", async () => {
  const { navigationForGrant } =
    await import("../../../../src/plugins/host/filesystem/codeNavigation.ts");
  const grant = navigationForGrant(
    root,
    "S1",
    () => true,
    <T,>() => Promise.resolve(({ view: "A", epoch: 7, items: [], complete: true }) as T),
  );
  await expect(grant.inspectCode("B", a, text(a))).rejects.toThrow("失效");
  const pending = grant.inspectCode("A", a, text(a));
  grant.invalidate();
  await expect(pending).rejects.toThrow("失效");
});
it("选区批注浮钮不截获行内定义的一次 Escape", async () => {
  const { row } = setup();
  const code = await row(a);
  const n = document.createTreeWalker(code, NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(n, 0, n, 2);
  fireEvent.pointerUp(code);
  expect(await screen.findByLabelText("选区操作")).toBeTruthy();
  fireEvent.keyDown(code, { key: "i", ctrlKey: true, shiftKey: true });
  expect(await screen.findByLabelText("行内定义")).toBeTruthy();
  expect(screen.queryByLabelText("选区操作")).toBeNull();
  fireEvent.keyDown(code, { key: "Escape" });
  fireEvent.keyUp(code, { key: "Escape" });
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  expect(screen.queryByLabelText("选区操作")).toBeNull();
});
it("文件预览仅显示已验证的路由，右键和行号使用同一位置，旧快捷键不再触发", async () => {
  const source = '@GetMapping("/list")';
  const routeSearch = vi.fn(() => Promise.resolve(({
    epoch: 4, complete: true, items:[{path:a,kind:"HTTP",name:"GET /list",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:false}}]
  })));
  const t = setup({ routeSearch }, () => source);
  const query = vi.fn(() => Promise.resolve(({complete:false,epoch:4,items:[b,c].map(path=>({path,kind:"HTTP",name:"GET /list · 静态",line:1,epoch:4,range}))})));
  t.grant.candidates=query;
  const code = await screen.findByText("GetMapping",{exact:false}).catch(()=>document.querySelector("code")!);
  const marker=await screen.findByRole("button",{name:/查找前端调用/});
  fireEvent.keyDown(code,{ctrlKey:true,altKey:true,key:"h"});
  expect(query).not.toHaveBeenCalled();
  fireEvent.contextMenu(code);
  fireEvent.click(screen.getByText(/查找前端调用/));
  await screen.findByText(/Service.java · 1/);
  expect(screen.queryByText(/部分结果/)).toBeNull();
  const partial = screen.getByRole("img", {name:"部分结果"});
  expect(partial.parentElement?.textContent).toBe("2");
  expect(partial.closest("[title]")).toBeNull();
  expect(screen.queryByText(/^(静态|精确|候选)$/)).toBeNull();
  expect(query).toHaveBeenCalledWith("routes",a,source,range.start);
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(marker);
  fireEvent.click(await screen.findByText(/Service.java · 1/));
  await waitFor(()=>expect(t.panel().tabs.length).toBe(2));
});
it("普通类不添加 HTTP 入口，历史按钮保持占位，Ctrl+Alt+左右导航",async()=>{
  const routeSearch=vi.fn();
  const t=setup({routeSearch});
  await t.row(a);
  expect(screen.getByRole("button",{name:"后退"}).hasAttribute("disabled")).toBe(true);
  await t.jump(a);
  await t.row(b);
  const move=(key:string)=>fireEvent.keyDown(document.querySelector("aside")!,{ctrlKey:true,altKey:true,key});
  move("ArrowLeft");
  await t.row(a);
  move("ArrowRight");
  await t.row(b);
  expect(routeSearch).not.toHaveBeenCalled();
  expect(screen.queryByText("返回来源")).toBeNull();
});
it("路由标记在当前编辑器先读取，完成后继续查询声明关系", async () => {
  let done!: () => void;
  const pending = new Promise<void>((resolve) => { done = resolve; });
  const routeSearch = vi.fn(async () => {
    await pending;
    return { epoch: 7, complete: false, items: [] };
  });
  const inspectCode = vi.fn((view: string) => Promise.resolve(({
    epoch: 7, view, complete: true, items: [],
  })));
  setup({ routeSearch, inspectCode, cancelView: vi.fn() }, () => '@GetMapping("/list")');
  await waitFor(() => expect(routeSearch).toHaveBeenCalledWith("/", a));
  const body = document.querySelector<HTMLElement>("[data-code-scroll]")!;
  Object.defineProperty(body, "clientHeight", { value: 300 });
  body.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
  body.querySelector<HTMLElement>("[data-file-line]")!.getBoundingClientRect =
    () => ({ top: 0, bottom: 20 }) as DOMRect;
  fireEvent.scroll(body);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)); });
  expect(inspectCode).not.toHaveBeenCalled();
  done();
  await waitFor(() => expect(inspectCode).toHaveBeenCalledTimes(2));
});

it("点击地球让未完成的视图查询让路，并且只打开一次候选列表", async () => {
  const cancelView = vi.fn();
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  const inspectCode = vi.fn(async (view: string) => {
    await wait;
    return { epoch: 7, view, complete: true, items: [] };
  });
  const t = setup({
    inspectCode, cancelView,
    routeSearch: () => Promise.resolve(({
      epoch: 7, complete: false,
      items: [{ path: a, name: "GET /list", kind: "HTTP", line: 1, epoch: 7,
        range, route: { direction: "definition" as const, uncertain: false } }],
    })),
  }, () => '@GetMapping("/list")');
  const candidates = vi.fn(() => {
    return Promise.resolve({ epoch: 7, complete: false, items: [] });
  });
  t.grant.candidates = candidates;
  const globe = await screen.findByRole("button", { name: /查找前端调用/ });
  await waitFor(() => expect(inspectCode).toHaveBeenCalledTimes(1));
  fireEvent.click(globe);
  await waitFor(() => expect(candidates).toHaveBeenCalledTimes(1));
  expect(cancelView).toHaveBeenCalledWith(inspectCode.mock.calls[0]![0]);
  expect(cancelView.mock.invocationCallOrder[0]).toBeLessThan(candidates.mock.invocationCallOrder[0]!);
  finish();
  await waitFor(() => expect(inspectCode).toHaveBeenCalledTimes(2));
  expect(candidates).toHaveBeenCalledTimes(1);
});

it("路由翻页后使用当前文件的事实，迟到候选在撤权后丢弃",async()=>{
  const routeSearch=vi.fn(()=>Promise.resolve(({epoch:7,complete:false,ticket:3,offset:0,total:2,items:[{path:b,name:"GET /list",kind:"HTTP",line:1,epoch:7,range}]})));
  const routePage=vi.fn(()=>Promise.resolve(({epoch:7,complete:false,ticket:3,offset:1,total:2,items:[{path:a,name:"GET /list",kind:"HTTP",line:1,epoch:7,range,route:{direction:"definition" as const,uncertain:false}}]})));
  const t=setup({routeSearch,routePage},()=> '@GetMapping("/list")');
  let done!:()=>void;
  const pending=new Promise<void>(resolve=>{done=resolve});
  t.grant.candidates=vi.fn(async()=>{await pending;return {epoch:7,complete:false,items:[{path:b,name:"GET /list",kind:"HTTP",line:1,epoch:7,range}]}});
  fireEvent.click(await screen.findByRole("button",{name:/查找前端调用/}));
  await waitFor(()=>expect(t.grant.candidates).toHaveBeenCalledTimes(1));
  expect(routeSearch).toHaveBeenCalledWith("/", a);
  expect(routePage).toHaveBeenCalledTimes(1);
  t.revoke();
  await act(()=>Promise.resolve(done()));
  expect(screen.queryByText(/Service.java · 1/)).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
});
it("设置遮挡的文件恢复后再检索路由，避让待处理请求并重新验证过期页", async () => {
  let busy = true;
  const routeSearch = vi.fn(() => Promise.resolve(({
    epoch: 4, complete: true, items: [{path:a,kind:"HTTP",name:"GET /list",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:false}}]
  }))).mockRejectedValueOnce(Error("会话或文件已变化"));
  setup({routeSearch, canDiscoverRoutes: () => !busy}, () => '@GetMapping("/list")');
  const panel = document.querySelector("aside")!;
  panel.setAttribute("inert", "");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
  expect(routeSearch).not.toHaveBeenCalled();
  panel.removeAttribute("inert");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
  expect(routeSearch).not.toHaveBeenCalled();
  busy = false;
  expect(await screen.findByRole("button", {name:/查找前端调用/}, {timeout:2000})).toBeTruthy();
  expect(routeSearch).toHaveBeenCalledTimes(2);
});
it("HTTP 首次点击后，其他面板的滚动不应关闭正在加载的候选", async () => {
  const t = setup({routeSearch: () => Promise.resolve(({
    epoch: 4, complete: true, items: [{path:a,kind:"HTTP",name:"GET /list",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:false}}]
  }))}, () => '@GetMapping("/list")');
  let finish!: () => void;
  const ready = new Promise<void>(resolve => {finish = resolve;});
  t.grant.candidates = vi.fn(async () => {
    await ready;
    return {complete:false,epoch:4,items:[{path:b,kind:"HTTP",name:"GET /list · 静态",line:1,epoch:4,range}]};
  });
  fireEvent.click(await screen.findByRole("button",{name:/查找前端调用/}));
  await screen.findByText(/正在查找关联接口/);
  fireEvent.scroll(document.body);
  await act(() => Promise.resolve(finish()));
  await screen.findByText(/可能还有其他匹配/);
  await waitFor(() => expect(t.panel().tabs).toHaveLength(2));
  expect(t.grant.candidates).toHaveBeenCalledTimes(1);
});

it("动态参数只标候选并解释具体路径段，完整列表不显示部分结果图标", async () => {
  const t = setup({routeSearch: () => Promise.resolve(({
    epoch:4,complete:true,items:[{path:a,name:"GET /system/user/{userId}",kind:"HTTP",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:true}}]
  }))}, () => '@GetMapping("/{userId}")');
  t.grant.candidates=vi.fn(()=>Promise.resolve(({complete:true,epoch:4,items:[{path:b,name:"GET /system/user/list · 候选",kind:"HTTP",line:1,epoch:4,range}]})));
  fireEvent.click(await screen.findByRole("button",{name:/查找前端调用/}));
  expect((await screen.findByText("候选")).getAttribute("data-hint")).toContain("「list」可能匹配「{userId}」");
  expect(screen.queryByRole("img",{name:"部分结果"})).toBeNull();
});

it("Ctrl+Alt+B 复核同版本可见声明与实现落点后直达", async () => {
  const t = richFixture();
  t.grant.candidates = () => Promise.resolve(({complete:true,epoch:4,items:[
    {path:b,name:"go",kind:"method",line:1,epoch:4,range}
  ]}));
  await t.ready();
  const code = document.querySelector('[data-file-line="2"] code')!;
  const walker = document.createTreeWalker(code,NodeFilter.SHOW_TEXT);
  let node;
  while ((node=walker.nextNode())) {
    const index = node.textContent!.indexOf("deleteBrand");
    if (index < 0) continue;
    window.getSelection()!.setBaseAndExtent(node,index,node,index+11);
    break;
  }
  fireEvent.keyDown(code,{key:"b",ctrlKey:true,altKey:true});
  await t.row(b);
  expect(screen.queryByText(/可能还有其他匹配/)).toBeNull();
});
it("Alt+F7 单条精确引用仍列出，空实现复用结果浮窗", async () => {
  const t = setup();
  t.grant.candidates = (op) => Promise.resolve(({complete:true,epoch:4,items:op === "implementation" ? [] : [
    {path:b,name:"go",kind:"method",line:1,epoch:4,range,exact:true}
  ]}));
  const code = await t.row(a);
  const node = document.createTreeWalker(code,NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(node,0,node,2);
  fireEvent.keyDown(code,{key:"F7",altKey:true});
  await screen.findByRole("dialog",{name:"查找引用"});
  fireEvent.keyDown(window,{key:"Escape"});
  await t.jump(a,"b",false,true);
  const empty = await screen.findByText("未找到匹配项");
  expect(empty.closest(".route-popup")).toBe(screen.getByRole("dialog",{name:"查找实现"}));
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("HTTP 空结果保留原地浮窗、路由、数量和部分覆盖标识", async () => {
  const t = setup({routeSearch: () => Promise.resolve(({
    epoch:4,complete:true,items:[{path:a,name:"GET /system/user/{id}",kind:"HTTP",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:true}}]
  }))}, () => '@GetMapping("/system/user/{id}")');
  t.grant.candidates = () => Promise.resolve(({complete:false,epoch:4,items:[]}));
  fireEvent.click(await screen.findByRole("button",{name:/查找前端调用/}));
  const empty = await screen.findByText("已分析范围内没有可打开的匹配项");
  const dialog = screen.getByRole("dialog",{name:"HTTP 接口"});
  expect(empty.closest(".route-popup")).toBe(dialog);
  expect(dialog.querySelector(".route-title")?.textContent).toContain("GET /system/user/{id}");
  expect(dialog.querySelector(".route-count")?.textContent).toBe("0");
  expect(dialog.querySelector('[aria-label="部分结果"]')).toBeTruthy();
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
});

it("行号栏在异步标记到达前后保持固定偏移和两位最小宽度", async () => {
  const t = richFixture();
  const check = () => {
    const lane = document.querySelector<HTMLElement>(".code-gutter")!;
    const number = document.querySelector<HTMLElement>("[data-annotation-line]")!;
    expect(lane.style.width).toBe("22px");
    expect(number.style.left).toBe(lane.style.width);
    expect(number.style.paddingRight).toBe("6px");
    expect(number.style.width).toContain("2ch");
    expect(document.querySelector("[data-file-line] code")?.classList.contains("pl-2")).toBe(true);
  };
  await waitFor(() => expect(document.querySelector("[data-file-line]")).toBeTruthy());
  check();
  await t.ready();
  check();
});
it("三位数文件从首行起保留三位行号", async () => {
  setup({}, () => Array(125).fill("go();").join("\n"));
  await waitFor(() => expect(document.querySelector('[data-annotation-line="1"]')).toBeTruthy());
  const numbers = document.querySelectorAll<HTMLElement>('[data-annotation-line]');
  expect(numbers.length).toBeGreaterThan(1);
  for (const number of numbers) {
    expect(number.style.width).toContain("3ch");
    expect(number.style.left).toBe("22px");
  }
});
