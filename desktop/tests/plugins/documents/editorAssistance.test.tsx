import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect } from "react";
import { activateHover, EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { Text } from "@codemirror/state";
import { afterEach, expect, it, vi } from "vitest";
import { SourceEditor } from "../../../src/plugins/documents/ui/SourceEditor.tsx";
import {useFileProblems} from "../../../src/plugins/documents/ui/fileProblems.tsx";
import {useProjectCheck} from "../../../src/plugins/documents/ui/projectCheck.tsx";
import {createShortcuts} from "../../../src/plugins/workbench/shortcuts/registry.ts";
import {createConfigurationScope} from "../../../src/plugins/configuration/storage/records.ts";
import { createMarkdownEditor } from "../../../src/plugins/documents/editor/editor.ts";
import {
  checkedEdits,
  editorQueries,
} from "../../../src/plugins/documents/editor/editorQuery.ts";
import type {
  EditorEntry,
  EditorIntelligence,
  EditorRequest,
  EditorPage,
  EditorOperation,
  CompletionEntry,
} from "../../../src/plugins/documents/editor/intelligence.ts";
const path = "C:/workspace/App.java";
const pos = (character: number, line = 0) => ({ line, character });
const range = (start: number, end: number, line = 0) => ({
  start: pos(start, line),
  end: pos(end, line),
});
const edit = (start: number, expected: string, insert: string, line = 0) => ({
  range: range(start, start + expected.length, line),
  expected,
  insert,
});
function completion(
  from: number,
  expected: string,
  insert: string,
  line = 0,
): CompletionEntry {
  return {
    op: "completion",
    id: insert,
    label: insert,
    kind: "class",
    qualifiedName: "example." + insert,
    sortKey: insert,
    replace: edit(from, expected, insert, line),
    imports: [],
  };
}
function page(
  q: EditorRequest,
  items: readonly EditorEntry[],
  extra?: Partial<EditorPage>,
): EditorPage {
  return {
    requestId: q.requestId,
    docId: q.docId,
    bufferVersion: q.bufferVersion,
    items,
    complete: true,
    ...extra,
  };
}
const disposers: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
});
function setup(
  text: string,
  operations: EditorOperation[],
  handle: (q: EditorRequest, signal: AbortSignal) => Promise<EditorPage>,
) {
  const editor = createMarkdownEditor({ saveMarkdown: vi.fn() });
  editor.receive(path, text);
  disposers.push(editor.dispose);
  const query = vi.fn(handle);
  let active = true;
  const listeners = new Set<() => void>();
  const provider: EditorIntelligence = {
    operations,
    current: () => active,
    subscribeInvalidation(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    query,
  };
  const diagnostics = vi.fn();
  const ui = render(
    <SourceEditor
      editor={editor}
      ownerProject="C:/workspace"
      path={path}
      wrap
      markerWidth={0}
      onReady={() => {}}
      onTools={() => {}}
      intelligence={provider}
      onDiagnostics={diagnostics}
    />,
  );
  const content = screen.getByRole("textbox", { name: "文件源码" });
  const view = EditorView.findFromDOM(content)!;
  const caret = (at: number) =>
    act(() => view.dispatch({ selection: { anchor: at } }));
  const input = (text: string) =>
    act(() => {
      const from = view.state.selection.main.head;
      view.dispatch({
        changes: { from, insert: text },
        selection: { anchor: from + text.length },
        userEvent: "input.type",
      });
    });
  const key = (key: string, altKey = false, ctrlKey = false) =>
    fireEvent.keyDown(content, { key, altKey, ctrlKey });
  return {
    ui,
    editor,
    provider,
    query,
    view,
    content,
    caret,
    input,
    key,
    diagnostics,
    invalidate: () => {
      for (const notify of listeners) notify();
    },
    revoke: () => {
      active = false;
    },
  };
}
it("输入两字符后按排序接受类型及必要导入，单次撤销且不合并打字历史", async () => {
  const { view, editor, input, caret, key, query } = setup(
    "package a;\n",
    ["completion"],
    (q) =>
      Promise.resolve(
        page(q, [
          completion(0, "Li", "ListB", 1),
          {
            ...completion(0, "Li", "ListA", 1),
            imports: [edit(0, "", "import example.ListA;\n")],
          },
        ]),
      ),
  );
  caret(view.state.doc.length);
  input("L");
  await act(() => Promise.resolve());
  expect(query).not.toHaveBeenCalled();
  input("i");
  const choices = await screen.findAllByRole("option");
  expect(choices[0]?.textContent).toContain("example.ListA");
  key("ArrowDown");
  expect(choices[1]?.getAttribute("aria-selected")).toBe("true");
  key("ArrowUp");
  key("Tab");
  expect(editor.snapshot(path)?.text).toBe(
    "import example.ListA;\npackage a;\nListA",
  );
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
  act(() => {
    undo(view);
  });
  expect(editor.snapshot(path)?.text).toBe("package a;\nLi");
});
it.each([
  ["Explicit interface members only", "部分结果，仅列出显式接口成员"],
  ["Unknown provider limitation", "Unknown provider limitation"],
])("补全保留完整名称并只翻译已知限制 %s", async (reason, message) => {
  const name = "example.".repeat(20) + "List";
  const { caret, key } = setup("Li", ["completion"], (q) =>
    Promise.resolve(
      page(
        q,
        [
          {
            ...completion(0, "Li", "List"),
            qualifiedName: name,
            typeName: name,
          },
          { ...completion(0, "Li", "ListB"), typeName: "String" },
        ],
        { complete: false, reason },
      ),
    ),
  );
  caret(2);
  key(" ", false, true);
  const choices = await screen.findAllByRole("option");
  expect(choices[0]?.querySelector("small")?.textContent).toBe(name);
  expect(choices[0]?.dataset.hint).toBe("List\n" + name);
  expect(choices[1]?.querySelector("small")?.textContent).toBe(
    "example.ListB · String",
  );
  expect(screen.getByText(message)).toBeInTheDocument();
});

it("成员完成后进入括号、显示活跃参数，离开后关闭", async () => {
  const { view, key, caret, input, query } = setup(
    "list",
    ["completion", "signatureHelp"],
    (q) =>
      Promise.resolve(
        page(
          q,
          q.action.op === "completion"
            ? [{ ...completion(5, "", "add"), kind: "method" }]
            : [
                {
                  op: "signatureHelp",
                  signatures: ["add(String name, int value)"],
                  activeSignature: 0,
                  activeParameter: 0,
                },
              ],
        ),
      ),
  );
  caret(4);
  input(".");
  await screen.findByRole("listbox");
  expect(query.mock.calls[0]?.[0].action).toMatchObject({
    trigger: ".",
    position: pos(5),
  });
  key("Enter");
  expect(view.state.doc.toString()).toBe("list.add()");
  expect(view.state.selection.main.head).toBe(9);
  const tip = await screen.findByRole("tooltip");
  expect(tip.querySelector("strong")?.textContent).toBe("String name");
  caret(0);
  expect(screen.queryByRole("tooltip")).toBeNull();
});
it("撤权、版本变化和输入法组合时不接受旧建议", async () => {
  const { view, content, caret, input, query, revoke, key } = setup(
    "x",
    ["completion"],
    (q) => Promise.resolve(page(q, [completion(0, "x", "text")])),
  );
  caret(1);
  fireEvent.keyDown(content, { key: "/", altKey: true });
  fireEvent.keyDown(content, { key: " ", ctrlKey: true, isComposing: true });
  expect(query).not.toHaveBeenCalled();
  key(" ", false, true);
  await screen.findByRole("option");
  revoke();
  key("Tab");
  expect(view.state.doc.toString()).toBe("x");
  input("y");
  await act(() => Promise.resolve());
  expect(query).toHaveBeenCalledTimes(1);
});
it("工作区变化立即作废菜单和下划线，合并重查诊断并拒绝旧选项", async () => {
  let inspections = 0;
  const { invalidate, caret, key, view, content, diagnostics } = setup(
    "bad",
    ["completion", "diagnostics"],
    (q) => {
      if (q.action.op === "completion")
        return Promise.resolve(page(q, [completion(0, "bad", "old")]));
      inspections++;
      const items: EditorEntry[] = [];
      if (inspections === 1)
        items.push({
          op: "diagnostics",
          id: "d",
          location: { path, range: range(0, 3) },
          severity: "error",
          message: "未知类型",
          rule: "undefined",
          related: [],
          fixIds: [],
        });
      return Promise.resolve(page(q, items));
    },
  );
  await waitFor(() =>
    expect(content.querySelector(".aaw-problem-error")).toBeTruthy(),
  );
  caret(3);
  key(" ", false, true);
  const old = await screen.findByRole("option");
  await act(async () => {
    invalidate();
    invalidate();
    await Promise.resolve();
  });
  expect(screen.queryByRole("option")).toBeNull();
  expect(content.querySelector(".aaw-problem-error")).toBeNull();
  expect(diagnostics).toHaveBeenLastCalledWith(undefined);
  fireEvent.click(old);
  expect(view.state.doc.toString()).toBe("bad");
  await waitFor(() =>
    expect(diagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ items: [] }),
    ),
  );
  expect(inspections).toBe(2);
});
it("工作区失效后立即输入，保留本次自动补全", async () => {
  const { caret, input, invalidate, key, view } = setup(
    "x",
    ["completion"],
    (q) => Promise.resolve(page(q, [completion(0, "xy", "fresh")])),
  );
  caret(1);
  invalidate();
  input("y");
  await screen.findByRole("option");
  key("Tab");
  expect(view.state.doc.toString()).toBe("fresh");
});
it("隐藏检查面板不取消任务，显式取消只终止该次项目请求", async () => {
  const {provider,editor,query}=setup("bad",["diagnostics"],(q,signal)=>
    q.action.op==="diagnostics" && q.action.scope==="project"
      ? new Promise(resolve=>signal.addEventListener("abort",()=>resolve(page(q,[]))))
      : Promise.resolve(page(q,[])));
  function Project({visible}:{visible:boolean}){
    const controls=useProjectCheck(provider,editor,path,()=>{},()=>{});
    return visible?controls:null;
  }
  const ui=render(<Project visible/>);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  const signal=query.mock.calls[0]![1];
  const project = screen.getByRole("region", { name: "项目检查" });
  expect(project).toHaveAttribute("aria-busy", "true");
  expect(project).toHaveTextContent("正在检查…");
  expect(project).not.toHaveTextContent("未发现问题");
  expect(screen.queryByRole("searchbox")).toBeNull();
  ui.rerender(<Project visible={false}/>);
  expect(signal.aborted).toBe(false);
  ui.rerender(<Project visible/>);
  fireEvent.click(screen.getByText("取消检查"));
  expect(signal.aborted).toBe(true);
  await act(()=>Promise.resolve());
  expect(screen.getByText("检查已取消")).toBeTruthy();
});
it.each([true, false])("项目零命中标清检查范围，无筛选框或重复说明，完整=%s", async (complete) => {
  const reason = "仅覆盖已解析的方法";
  const { provider, editor, content } = setup("run()", ["diagnostics"], q =>
    Promise.resolve(page(q, [], { complete, reason: complete ? undefined : reason, current: () => true })));
  function Problems() {
    const { report, button } = useFileProblems(provider, undefined, content, editor, path, () => {});
    useEffect(() => report({ items: [], complete: false, reason,
      open: () => false, current: () => provider.current(),
    }), [report]);
    return button;
  }
  render(<Problems />);
  fireEvent.click(screen.getByRole("button", { name: "当前文件仅完成部分检查" }));
  expect(screen.getByRole("region", { name: "当前文件" })).toHaveTextContent(reason);
  const project = screen.getByRole("region", { name: "项目检查" });
  expect(project).not.toHaveTextContent("未发现问题");
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  await waitFor(() => expect(project).toHaveTextContent(complete ? "当前语言未发现问题" : "已检查范围内未发现问题"));
  if (!complete) {
    expect(project).toHaveTextContent("部分检查");
    expect(project).not.toHaveTextContent("当前语言未发现问题");
  }
  expect(screen.getAllByText(reason)).toHaveLength(1);
  expect(screen.queryByRole("searchbox")).toBeNull();
});
it("项目检查空分页只有本页结论，不能以空页宣告项目没有问题", async () => {
  const { provider, editor } = setup("run()", ["diagnostics"], q =>
    Promise.resolve(page(q, [], { complete: !!q.cursor, nextCursor: q.cursor ? null : "next", current: () => true })));
  function Project() {
    return useProjectCheck(provider, editor, path, () => {}, () => {});
  }
  render(<Project />);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  await screen.findByText("本页未发现问题 · 尚有下一页");
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(screen.getByText("下一页检查结果"));
  await screen.findByText("本页未发现问题");
  expect(screen.queryByText("当前语言未发现问题")).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.getByText("上一页检查结果")).toBeEnabled();
});
it("切换文件后不保留上一份项目检查的错误", async () => {
  const {provider,editor}=setup("bad",["diagnostics"],()=>Promise.reject(Error()));
  function Project({file}:{file:string}){
    return useProjectCheck(provider,editor,file,()=>{},()=>{});
  }
  const ui=render(<Project file={path}/>);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  await screen.findByText(/检查未完成/);
  ui.rerender(<Project file="Other.java"/>);
  expect(screen.queryByText(/检查未完成/)).toBeNull();
});
it.each(["关闭","翻页"])("复核期间%s不会打开原检查目标",async change=>{
  let confirm!:(ok:boolean)=>void;
  const {provider,editor}=setup("bad",["diagnostics"],q=>Promise.resolve(page(q,[
    {op:"diagnostics",id:"x",location:{path,range:range(0,1)},severity:"error",message:q.cursor?"第二条":"第一条",rule:"type",related:[],fixIds:[]},
  ],{current:()=>true,complete:false,nextCursor:q.cursor?null:"next",confirmTarget:()=>new Promise<boolean>(resolve=>{confirm=resolve;})})));
  const open=vi.fn();
  const panel={};
  function Project({visible}:{visible:boolean}){
    const controls=useProjectCheck(provider,editor,path,open,()=>{},undefined,visible?panel:undefined);
    return visible?controls:null;
  }
  const ui=render(<Project visible/>);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  fireEvent.click(await screen.findByText("第一条"));
  if(change==="关闭")ui.rerender(<Project visible={false}/>);
  else fireEvent.click(screen.getByText("下一页检查结果"));
  await act(()=>Promise.resolve(confirm(true)));
  expect(open).not.toHaveBeenCalled();
});
it("主动检查保持独立，翻页保留部分原因，撤权后不能定位", async () => {
  const {provider,editor,query,revoke}=setup("bad",["diagnostics"],q=>Promise.resolve(page(q,[
    {op:"diagnostics",id:"x",location:{path,range:range(0,1)},severity:"error",message:q.cursor?"末页":"首页",rule:"rule",related:[],fixIds:[]},
  ],{current:()=>provider.current(),complete:false,nextCursor:q.cursor?null:"second",reason:q.cursor?undefined:"仅部分依赖"})));
  const open=vi.fn();
  function Project(){
    return useProjectCheck(provider,editor,path,open,()=>{});
  }
  render(<Project/>);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  await screen.findByText("首页");
  expect(query.mock.calls[0]?.[0].action).toEqual({op:"diagnostics",scope:"project"});
  fireEvent.click(screen.getByText("下一页检查结果"));
  const last=await screen.findByText("末页");
  expect(screen.queryByText("首页")).toBeNull();
  expect(screen.getByText("仅部分依赖")).toBeTruthy();
  revoke();
  fireEvent.click(last);
  expect(open).not.toHaveBeenCalled();
});
it("Java 仅部分检查且无确定问题时显示中性提示，展开后不重复悬浮说明", () => {
  const { provider, content } = setup("run()", ["diagnostics"], q => Promise.resolve(page(q, [])));
  const hook = renderHook(() => useFileProblems(provider, undefined, content));
  act(() => hook.result.current.report({
    items: [], complete: false,
    reason: "Only explicit Java source signatures and provable argument mismatches are covered",
    open: () => false, current: () => provider.current(),
  }));
  const ui = render(<>{hook.result.current.button}</>);
  const info = screen.getByRole("button", { name: "当前文件仅完成部分检查" });
  expect(info.querySelector("svg")).toBeTruthy();
  expect(info).toHaveAttribute("data-hint", "当前文件仅完成部分检查");
  fireEvent.click(info);
  ui.rerender(<>{hook.result.current.button}</>);
  expect(info).not.toHaveAttribute("data-hint");
  expect(screen.getByText(/仅检查 Java 源码中声明的方法和能确定的参数不匹配/)).toBeTruthy();
  expect(screen.queryByText("当前文件未发现问题")).toBeNull();
  fireEvent.pointerDown(info);
  ui.rerender(<>{hook.result.current.button}</>);
  fireEvent.click(info);
  ui.rerender(<>{hook.result.current.button}</>);
  expect(info).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(info);
  ui.rerender(<>{hook.result.current.button}</>);
  expect(info).toHaveAttribute("aria-expanded", "true");
  fireEvent(window, new Event("resize"));
  ui.rerender(<>{hook.result.current.button}</>);
  expect(info).toHaveAttribute("aria-expanded", "false");
});

it("Alt+6 打开部分结果，翻页后复核定位，失效列表不可操作", () => {
  const registry = createShortcuts(createConfigurationScope({
    getItem: () => null, setItem: () => {},
  }, "test"), () => {});
  disposers.push(registry.attach(window), () => registry.dispose());
  const {provider,content,revoke}=setup("bad",["diagnostics"],q=>Promise.resolve(page(q,[])));
  const hook=renderHook(()=>useFileProblems(provider,registry.service,content));
  const open=vi.fn(()=>true);
  const items=Array.from({length:41},(_,i)=>({
    op:"diagnostics" as const,id:String(i),location:{path,range:range(0,3)},severity:"error" as const,
    rule:"type",message:"错误"+i,related:[],fixIds:[],
  }));
  act(()=>hook.result.current.report({items,complete:false,reason:"缺少依赖",open,current:()=>provider.current()}));
  const ui=render(<>{hook.result.current.button}</>);
  fireEvent.keyDown(content,{key:"6",code:"Digit6",altKey:true});
  ui.rerender(<>{hook.result.current.button}</>);
  expect(screen.getByText("缺少依赖")).toBeTruthy();
  expect(screen.queryByText("错误40")).toBeNull();
  fireEvent.click(screen.getByText("下一页"));
  ui.rerender(<>{hook.result.current.button}</>);
  fireEvent.keyDown(screen.getByText("错误40"), {key:"F4",code:"F4"});
  expect(open).toHaveBeenCalledWith(40,false);
  act(()=>registry.service.update("problems.source",["F8"]));
  fireEvent.keyDown(content,{key:"6",code:"Digit6",altKey:true});
  ui.rerender(<>{hook.result.current.button}</>);
  fireEvent.keyDown(screen.getByText("错误0"),{key:"F4",code:"F4"});
  expect(open).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByText("错误0"),{key:"F8",code:"F8"});
  expect(open).toHaveBeenLastCalledWith(0,false);
  revoke();
  hook.rerender();
  expect(hook.result.current.button).toBeNull();
});
it.each([
  [true, path],
  [false, path],
  [true, "C:\\workspace\\App.java"],
] as const)(
  "覆盖完整度为 %s、路径为 %s 时只展示已核对的修复，用户确认后一次撤销",
  async (complete, diagnosticPath) => {
    const { view, content, diagnostics, key, caret, query } = setup(
      "bad()",
      ["diagnostics", "codeActions"],
      (q) =>
        Promise.resolve(
          page(
            q,
            q.action.op === "diagnostics"
              ? [
                  {
                    op: "diagnostics",
                    id: "bad-call",
                    location: { path: diagnosticPath, range: range(0, 3) },
                    severity: "error",
                    message: "未定义方法",
                    rule: "undefined",
                    related: [],
                    fixIds: ["fix"],
                  },
                ]
              : [
                  {
                    op: "codeActions",
                    id: "fix",
                    title: "改为 run",
                    edits: [edit(0, "bad", "run")],
                  },
                  {
                    op: "codeActions",
                    id: "unknown",
                    title: "未关联的修复",
                    edits: [edit(0, "bad", "unrelated")],
                  },
                ],
            complete ? {} : { complete: false, reason: "仅检查显式签名" },
          ),
        ),
    );
    await waitFor(() =>
      expect(content.querySelector(".aaw-problem-error")?.textContent).toBe(
        "bad",
      ),
    );
    expect(diagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ complete }),
    );
    caret(1);
    key("Enter", true);
    const choice = await screen.findByRole("option", { name: "改为 run" });
    expect(screen.queryByText("未关联的修复")).toBeNull();
    if (!complete) expect(screen.getByText("仅检查显式签名")).toBeTruthy();
    expect(view.state.doc.toString()).toBe("bad()");
    expect(query.mock.calls.at(-1)?.[0].action).toEqual({
      op: "codeActions",
      diagnosticId: "bad-call",
      range: range(0, 3),
    });
    fireEvent.click(choice);
    expect(view.state.doc.toString()).toBe("run()");
    expect(content.querySelector(".aaw-problem-error")).toBeNull();
    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe("bad()");
  },
);
it("悬停使用源码位置，按纯文本显示说明并在滚动时清除", async () => {
  const { view, query } = setup("value", ["hover"], (q) =>
    Promise.resolve(
      page(q, [
        {
          op: "hover",
          declaration: range(0, 5),
          signature: "String value",
          summary: "<b>名称</b>",
          source: { path, range: range(0, 5) },
        },
      ]),
    ),
  );
  // Allow the asynchronous per-document indentation reconfiguration to finish.
  await act(() => Promise.resolve());
  act(() => activateHover(view, 2, 1));
  expect(await screen.findByText("<b>名称</b>")).toBeTruthy();
  expect(query.mock.calls[0]?.[0].action).toEqual({
    op: "hover",
    position: pos(2),
  });
  fireEvent.scroll(view.scrollDOM);
  expect(screen.queryByText("<b>名称</b>")).toBeNull();
});
const call = {
  op: "hover",
  declaration: range(0, 5),
  signature: "String value",
  summary: "普通说明",
  source: { path: "C:/workspace/src/Model.java", range: range(3, 8, 10) },
} as const;
it("滚动前的光标测量迟到，不能取消后来的 Ctrl 指针查询", async () => {
  const { view, content, query } = setup("value", ["hover"], (q) => Promise.resolve(page(q, [call])));
  await act(() => Promise.resolve());
  vi.spyOn(view, "posAtCoords").mockReturnValue(2);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 20, right: 20, top: 0, bottom: 22 });
  const measure = vi.spyOn(view, "requestMeasure");
  fireEvent.scroll(view.scrollDOM);
  const request = measure.mock.calls.map(args => args[0]).find(args =>
    args?.key && typeof args.key === "object" && "scrolled" in args.key,
  );
  expect(request).toHaveProperty("write");
  fireEvent.mouseMove(content, { ctrlKey: true, clientX: 20, clientY: 10 });
  expect(query).toHaveBeenCalledOnce();
  await act(() => Promise.resolve(request!.write!(false, view)));
  expect(query.mock.calls[0]![1].aborted).toBe(false);
  await waitFor(() => expect(content.querySelector(".aaw-definition-link")).toBeTruthy());
});
it("Ctrl 悬停按声明文件、签名、操作提示分层，只强调标识符并保留源签名", async () => {
  const signature = "List<value> value(value user)";
  const { view, content } = setup("value", ["hover"], (q) =>
    Promise.resolve(page(q, [{ ...call, signature }])));
  await act(() => Promise.resolve());
  fireEvent.mouseMove(content, { ctrlKey: true });
  act(() => activateHover(view, 2, 1));
  const tip = await screen.findByRole("tooltip");
  expect(Array.from(tip.children, row => row.textContent)).toEqual([
    "声明位置 · Model.java:11:4", signature, "Ctrl + 单击转到声明",
  ]);
  const name = tip.querySelector("b");
  expect(name?.textContent).toBe("value");
  expect(name?.previousSibling?.textContent).toBe("List<value> ");
  expect(tip.querySelector("value")).toBeNull();
});
it("预判在正式停留后才失效也要按当前版本查询", async () => {
  let fail!: () => void;
  const { view, content, query } = setup("value", ["hover"], async (q) => {
    if (query.mock.calls.length === 1) {
      await new Promise<void>((_, reject) => { fail = () => reject(Error("失效")); });
    }
    return page(q, [call]);
  });
  await act(() => Promise.resolve());
  vi.spyOn(view, "posAtCoords").mockReturnValue(2);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 20, right: 20, top: 0, bottom: 22 });
  fireEvent.mouseMove(content, { ctrlKey: true, clientX: 20, clientY: 10 });
  act(() => activateHover(view, 2, 1));
  await act(() => Promise.resolve(fail()));
  expect(query).toHaveBeenCalledTimes(2);
  expect(await screen.findByText("声明位置 · Model.java:11:4")).toBeTruthy();
});
it("预判被取消时不阻止正式悬停按当前版本查询", async () => {
  const { view, content, query } = setup("value", ["hover"], (q) => {
    if (query.mock.calls.length === 1) return Promise.reject(Error("失效"));
    return Promise.resolve(page(q, [call]));
  });
  await act(() => Promise.resolve());
  vi.spyOn(view, "posAtCoords").mockReturnValue(2);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 20, right: 20, top: 0, bottom: 22 });
  fireEvent.mouseMove(content, { ctrlKey: true, clientX: 20, clientY: 10 });
  await act(() => Promise.resolve());
  expect(query).toHaveBeenCalledOnce();
  expect(content.querySelector(".aaw-definition-link")).toBeNull();
  act(() => activateHover(view, 2, 1));
  expect(await screen.findByText("声明位置 · Model.java:11:4")).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(2);
});
it.each([true, false])("Ctrl 链接在指针命中已验证符号后出现，点击先收起 %s", async (ctrlFirst) => {
  const { view, content, query } = setup("value", ["hover"], (q) =>
    Promise.resolve(page(q, [call])),
  );
  await act(() => Promise.resolve());
  vi.spyOn(view, "posAtCoords").mockReturnValue(2);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 20, right: 20, top: 0, bottom: 22 });
  const move = () => fireEvent.mouseMove(content, { clientX: 20, clientY: 11, ctrlKey: ctrlFirst });
  const control = () => fireEvent.keyDown(content, { key: "Control", ctrlKey: true });
  if (ctrlFirst) { control(); move(); } else { move(); control(); }
  const link = () => content.querySelector(".aaw-definition-link");
  await waitFor(() => expect(link()?.textContent).toBe("value"));
  expect(screen.queryByText(/声明位置/)).toBeNull();
  act(() => activateHover(view, 2, 1));
  expect(await screen.findByText("声明位置 · Model.java:11:4")).toBeTruthy();
  expect(query).toHaveBeenCalledOnce();
  fireEvent.pointerDown(content, { ctrlKey: true });
  expect(link()).toBeNull();
  expect(screen.queryByText(/声明位置/)).toBeNull();
});
it.each([
  [0, 1, 0],
  [5, -1, 4],
] as const)(
  "Ctrl 悬停命中首尾字符 %i，松开后恢复说明",
  async (at, side, expected) => {
    const { view, content, query } = setup("value", ["hover"], (q) =>
      Promise.resolve(
        page(q, [call], {
          complete: false,
          reason: "Only uniquely resolved direct calls are covered",
        }),
      ),
    );
    await act(() => Promise.resolve());
    fireEvent.mouseMove(content, { ctrlKey: true });
    act(() => activateHover(view, at, side));
    expect(await screen.findByText("声明位置 · Model.java:11:4")).toBeTruthy();
    expect(
      screen.getByText("部分结果，仅覆盖能唯一确定目标的直接调用"),
    ).toBeTruthy();
    expect(query.mock.calls[0]?.[0].action).toEqual({
      op: "hover",
      position: pos(expected),
    });
    fireEvent.keyUp(content, { key: "Control" });
    expect(await screen.findByText("普通说明")).toBeTruthy();
    expect(screen.queryByText(/声明位置/)).toBeNull();
  },
);
it.each(
  (
    [
      [call, call],
      [{ ...call, signature: " " }],
      [
        {
          ...call,
          source: { ...call.source, path: "C:/workspace/../secret.java" },
        },
      ],
      [
        {
          ...call,
          source: { ...call.source, path: "C:/workspace2/secret.java" },
        },
      ],
      [{ ...call, declaration: range(1, 5) }],
    ] as EditorEntry[][]
  ).map((items) => ({ items })),
)("Ctrl 悬停不猜测或暴露越界位置 %#", async ({ items }) => {
  const { view, content, query } = setup("value", ["hover"], (q) =>
    Promise.resolve(page(q, items)),
  );
  await act(() => Promise.resolve());
  fireEvent.keyDown(content, { key: "Control", ctrlKey: true });
  await act(() => Promise.resolve(activateHover(view, 0, 1)));
  expect(query).toHaveBeenCalledOnce();
  expect(screen.queryByText(/声明位置|secret/)).toBeNull();
});
it("修改后撤销、移出和卸载均取消 Ctrl 悬停", async () => {
  const { view, content, query, input, ui } = setup(
    "value",
    ["hover"],
    (q, signal) =>
      new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve(page(q, [call]))),
      ),
  );
  await act(() => Promise.resolve());
  const request = () => {
    fireEvent.keyDown(content, { key: "Control", ctrlKey: true });
    act(() => activateHover(view, 0, 1));
    return query.mock.calls.at(-1)![1];
  };
  const before = request();
  input("x");
  act(() => {
    undo(view);
  });
  expect(before.aborted).toBe(true);
  expect(view.state.doc.toString()).toBe("value");
  const after = request();
  fireEvent.mouseLeave(content);
  expect(after.aborted).toBe(true);
  const last = request();
  ui.unmount();
  expect(last.aborted).toBe(true);
  expect(screen.queryByText(/声明位置/)).toBeNull();
});
it("鼠标停留时按 Ctrl 重查，松开后丢弃迟到的位置", async () => {
  let reply!: () => void;
  const { view, content, query } = setup("value", ["hover"], async (q) => {
    if (query.mock.calls.length === 2)
      await new Promise<void>((resolve) => {
        reply = resolve;
      });
    return page(q, [call]);
  });
  await act(() => Promise.resolve());
  act(() => activateHover(view, 3, 1));
  expect(await screen.findByText("普通说明")).toBeTruthy();
  fireEvent.keyDown(content, { key: "Control", ctrlKey: true });
  expect(query).toHaveBeenCalledTimes(2);
  fireEvent.keyUp(content, { key: "Control" });
  expect(query.mock.calls[1]![1].aborted).toBe(true);
  await act(() => Promise.resolve(reply()));
  expect(await screen.findByText("普通说明")).toBeTruthy();
  expect(screen.queryByText(/声明位置/)).toBeNull();
});
it("输入时自动滚动到可见光标不取消补全，离开视口才收起", async () => {
  let done!: () => void;
  const { view, input, query } = setup(
    "",
    ["completion"],
    (q) =>
      new Promise((resolve) => {
        done = () => resolve(page(q, [completion(0, "Sy", "SysConfig")]));
      }),
  );
  vi.spyOn(view.scrollDOM, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 320, 240),
  );
  const coords = vi
    .spyOn(view, "coordsAtPos")
    .mockReturnValue(new DOMRect(10, 180, 1, 16));
  input("Sy");
  await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  fireEvent.scroll(view.scrollDOM);
  await waitFor(() => expect(coords).toHaveBeenCalled());
  await act(() => Promise.resolve(done()));
  expect(await screen.findByRole("option")).toBeTruthy();
  coords.mockReturnValue(new DOMRect(10, 320, 1, 16));
  fireEvent.scroll(view.scrollDOM);
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
});
it("关闭能力后仍能正常录入，未声明能力零调用", async () => {
  const { input, key, query, view } = setup("", [], (q) =>
    Promise.resolve(page(q, [])),
  );
  input("ab.");
  key(" ", false, true);
  await act(() => Promise.resolve());
  expect(view.state.doc.toString()).toBe("ab.");
  expect(query).not.toHaveBeenCalled();
});
it("拒绝错误原文、重叠导入、代理对中部、越界和携带其他文件的编辑", () => {
  const text = Text.of(["😸foo"]);
  expect(checkedEdits(text, [edit(0, "😸", "😀")])).toBeTruthy();
  expect(checkedEdits(text, [edit(1, "\uDE38", "x")])).toBeUndefined();
  expect(checkedEdits(text, [edit(2, "xxx", "x")])).toBeUndefined();
  expect(
    checkedEdits(text, [edit(2, "foo", "bar"), edit(2, "", "import")]),
  ).toBeUndefined();
  expect(checkedEdits(text, [edit(0, "", "x", 1)])).toBeUndefined();
  const other = { ...edit(2, "foo", "bar"), path: "other.java" };
  expect(checkedEdits(text, [other])).toBeUndefined();
});
it.each(["Li", "La"])("重开同路径同版本为 %s 时拒绝旧补全并应用新补全", async (next) => {
  const editor = createMarkdownEditor({ saveMarkdown: vi.fn() });
  const project = "C:/workspace";
  const text = Text.of(["Li"]);
  const action = { op: "completion", position: pos(2) } as const;
  const oldItem = completion(0, "Li", "ListOld");
  const nextText = Text.of([next]);
  const newItem = completion(0, next, next + "New");
  let resolve!: (value: EditorPage) => void;
  const query = vi.fn<EditorIntelligence["query"]>((q) =>
    Promise.resolve(page(q, [newItem])),
  );
  query.mockImplementationOnce(
    () => new Promise<EditorPage>((done) => {
      resolve = done;
    }),
  );
  const queue = editorQueries(editor, path, {
    operations: ["completion"],
    current: () => true,
    query,
  });
  let release = editor.retain(path, project);
  try {
    editor.receive(path, text.toString());
    const original = editor.snapshot(path)!;
    const delayed = queue.query(action, text);
    const [request, signal] = query.mock.calls[0]!;
    release();
    expect(editor.snapshot(path)).toBeUndefined();
    release = editor.retain(path, project);
    editor.receive(path, next);
    const reopened = editor.snapshot(path)!;
    expect(reopened.path).toBe(original.path);
    expect(reopened.text).toBe(next);
    expect(reopened.bufferVersion).toBe(original.bufferVersion);
    expect(reopened.docId).not.toBe(original.docId);

    // 先交付旧响应，避免新请求主动取消它而掩盖文档身份校验。
    expect(signal.aborted).toBe(false);
    resolve(page(request, [oldItem]));
    expect(await delayed).toBeUndefined();
    const oldEdits = checkedEdits(text, [oldItem.replace])!;
    expect(editor.applyEdits(original, oldEdits, "completion")).toBe(false);
    expect(editor.snapshot(path)).toBe(reopened);

    const result = await queue.query(action, nextText);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]![0].docId).toBe(reopened.docId);
    expect(result?.current()).toBe(true);
    const item = result?.items[0];
    if (!result || item?.op !== "completion") throw Error("缺少新文档的补全");
    const edits = checkedEdits(nextText, [item.replace])!;
    expect(editor.applyEdits(result.snapshot, edits, "completion")).toBe(true);
    expect(editor.snapshot(path)?.text).toBe(next + "New");
  } finally {
    queue.dispose();
    release();
    editor.dispose();
  }
});

it("同类请求取消，迟到和伪造版本失效，循环游标不继续翻页", async () => {
  let resolve!: (page: EditorPage) => void;
  const { editor, provider, query } = setup(
    "a",
    ["completion"],
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const queue = editorQueries(editor, path, provider);
  const text = Text.of(["a"]);
  const first = queue.query({ op: "completion", position: pos(1) }, text);
  const req = query.mock.calls[0]!;
  queue.cancel("completion");
  expect(req[1].aborted).toBe(true);
  resolve(page(req[0], []));
  expect(await first).toBeUndefined();
  query.mockImplementation((q) =>
    Promise.resolve(page(q, [], { bufferVersion: 99 })),
  );
  expect(
    await queue.query({ op: "completion", position: pos(1) }, text),
  ).toBeUndefined();
  query.mockImplementation((q) =>
    Promise.resolve(page(q, [], { nextCursor: "loop" })),
  );
  expect(
    await queue.query({ op: "completion", position: pos(1) }, text),
  ).toBeUndefined();
  expect(query).toHaveBeenCalledTimes(4);
  queue.dispose();
});

it("补全按需续页，键盘激活新的一页并应用", async () => {
  const { query, key, editor, caret } = setup("Li", ["completion"], (q) =>
    Promise.resolve(
      page(
        q,
        [completion(0, "Li", q.cursor ? "ListB" : "ListA")],
        q.cursor ? {} : { complete: false, nextCursor: "b" },
      ),
    ),
  );
  caret(2);
  key(" ", false, true);
  await screen.findByText("加载更多补全");
  expect(query).toHaveBeenCalledTimes(1);
  key("ArrowDown");
  key("Enter");
  await screen.findByText("ListB");
  expect(screen.queryByText("ListA")).toBeNull();
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1]![0].requestId).toBe(
    query.mock.calls[0]![0].requestId,
  );
  expect(query.mock.calls[1]![0].cursor).toBe("b");
  key("Tab");
  expect(editor.snapshot(path)?.text).toBe("ListB");
});

it("补全可回到上一页并重新验证，不驻留已经离开的选项", async () => {
  const { query, key, editor, caret } = setup("Li", ["completion"], (q) =>
    Promise.resolve(
      page(
        q,
        [completion(0, "Li", q.cursor ? "ListB" : "ListA")],
        q.cursor ? {} : { complete: false, nextCursor: "b" },
      ),
    ),
  );
  caret(2);
  key(" ", false, true);
  fireEvent.click(await screen.findByText("加载更多补全"));
  await screen.findByText("ListB");
  key("ArrowUp");
  key("Enter");
  await screen.findByText("ListA");
  expect(screen.queryByText("ListB")).toBeNull();
  expect(query.mock.calls[2]![0].requestId).not.toBe(
    query.mock.calls[0]![0].requestId,
  );
  key("Tab");
  expect(editor.snapshot(path)?.text).toBe("ListA");
});

it("多页查询线性校验，仍保留各页独立的失效通知", async () => {
  let checks = 0;
  let expired = -1;
  const { editor, provider } = setup("a", ["completion"], (q) => {
    const n = Number(q.cursor ?? 0);
    return Promise.resolve(
      page(q, [completion(0, "a", "a" + n)], {
        nextCursor: n < 99 ? String(n + 1) : null,
        current: () => {
          checks++;
          return expired !== n;
        },
      }),
    );
  });
  const queue = editorQueries(editor, path, provider);
  const result = await queue.query(
    { op: "completion", position: pos(1) },
    Text.of(["a"]),
  );
  expect(result?.items).toHaveLength(100);
  expect(checks).toBeLessThan(500);
  expired = 55;
  expect(result?.current()).toBe(false);
  queue.dispose();
});
it("项目问题按完整路径分组，筛选后 F4 复核同名文件", async () => {
  const registry = createShortcuts(
    createConfigurationScope(
      {
        getItem: () => null,
        setItem: () => {},
      },
      "test",
    ),
    () => {},
  );
  disposers.push(registry.attach(window), () => registry.dispose());
  disposers.push(registry.service.enable("problems.source"));
  const open = vi.fn();
  const confirmTarget = vi.fn(() => Promise.resolve(true));
  const { provider, editor } = setup("bad", ["diagnostics"], (q) =>
    Promise.resolve(
      page(
        q,
        ["one/A.java", "two/A.java", "one/A.java"].map((file, i) => ({
          op: "diagnostics" as const,
          id: String(i),
          location: { path: file, range: range(0, 1) },
          severity: "error" as const,
          message: "问题" + i,
          rule: "type",
          related: [],
          fixIds: [],
        })),
        { current: () => true, confirmTarget },
      ),
    ),
  );
  function Project() {
    return useProjectCheck(
      provider,
      editor,
      path,
      open,
      () => {},
      registry.service,
    );
  }
  render(<Project />);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  await screen.findByText("问题2");
  expect(
    screen.getByRole("group", { name: "one/A.java" }).textContent,
  ).toContain("问题2");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "TWO" } });
  expect(screen.queryByText("问题0")).toBeNull();
  fireEvent.keyDown(screen.getByText("问题1"), { key: "F4", code: "F4" });
  await waitFor(() => expect(open).toHaveBeenCalledWith("two/A.java", 1));
  expect(confirmTarget).toHaveBeenCalledWith("two/A.java");
});

it("本页筛选无匹配仍可向前后翻页，保留筛选并丢弃旧定位复核", async () => {
  let confirm!: (ok: boolean) => void;
  const open = vi.fn();
  const { provider, editor } = setup("bad", ["diagnostics"], (q) =>
    Promise.resolve(
      page(
        q,
        [
          {
            op: "diagnostics",
            id: "x",
            location: { path, range: range(0, 1) },
            severity: "error",
            message: q.cursor ? "末页" : "首页",
            rule: "type",
            related: [],
            fixIds: [],
          },
        ],
        {
          current: () => true,
          complete: false,
          nextCursor: q.cursor ? null : "next",
          confirmTarget: () =>
            new Promise<boolean>((resolve) => {
              confirm = resolve;
            }),
        },
      ),
    ),
  );
  function Project() {
    return useProjectCheck(provider, editor, path, open, () => {});
  }
  render(<Project />);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  fireEvent.click(await screen.findByText("首页"));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "末页" },
  });
  await act(() => Promise.resolve(confirm(true)));
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText("本页无匹配问题")).toBeTruthy();
  fireEvent.click(screen.getByText("下一页检查结果"));
  await screen.findByText("末页");
  fireEvent.click(screen.getByText("上一页检查结果"));
  await screen.findByText("本页无匹配问题");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(screen.getByText("首页")).toBeTruthy();
});
it("第三页往回走仅重放所需游标，中途取消后不显示晚到结果", async () => {
  let rounds = 0;
  let finish!: () => void;
  const { provider, editor, query } = setup("bad", ["diagnostics"], (q) => {
    if (!q.cursor) rounds++;
    const result = page(
      q,
      [
        {
          op: "diagnostics",
          id: "x",
          location: { path, range: range(0, 1) },
          severity: "error",
          message: q.cursor ?? "首页",
          rule: "type",
          related: [],
          fixIds: [],
        },
      ],
      {
        current: () => true,
        complete: false,
        nextCursor: q.cursor === "三" ? null : q.cursor ? "三" : "二",
      },
    );
    if (rounds === 2 && q.cursor === "二")
      return new Promise<EditorPage>((resolve) => {
        finish = () => resolve(result);
      });
    return Promise.resolve(result);
  });
  function Project() {
    return useProjectCheck(
      provider,
      editor,
      path,
      () => {},
      () => {},
    );
  }
  render(<Project />);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  fireEvent.click(await screen.findByText("下一页检查结果"));
  await screen.findByText("二");
  fireEvent.click(screen.getByText("下一页检查结果"));
  await screen.findByText("三");
  fireEvent.click(screen.getByText("上一页检查结果"));
  await waitFor(() =>
    expect(query.mock.calls.map(([q]) => q.cursor)).toEqual([
      undefined,
      "二",
      "三",
      undefined,
      "二",
    ]),
  );
  fireEvent.click(screen.getByText("取消检查"));
  await act(() => Promise.resolve(finish()));
  expect(screen.queryByText("二")).toBeNull();
  expect(screen.getByText("检查已取消")).toBeTruthy();
});
it("F4 复核失败后翻页显示新页部分检查原因，不再显示旧定位错误", async () => {
  const registry = createShortcuts(
    createConfigurationScope(
      { getItem: () => null, setItem: () => {} },
      "test",
    ),
    () => {},
  );
  disposers.push(registry.service.enable("problems.source"), () =>
    registry.dispose(),
  );
  const open = vi.fn();
  const { provider, editor } = setup("bad", ["diagnostics"], (q) =>
    Promise.resolve(
      page(
        q,
        [
          {
            op: "diagnostics",
            id: "x",
            location: { path, range: range(0, 1) },
            severity: "error",
            message: q.cursor ? "第二条" : "第一条",
            rule: "type",
            related: [],
            fixIds: [],
          },
        ],
        {
          current: () => true,
          complete: false,
          nextCursor: q.cursor ? null : "next",
          reason: q.cursor ? "仅部分依赖" : undefined,
          confirmTarget: () => Promise.resolve(false),
        },
      ),
    ),
  );
  function Project() {
    return useProjectCheck(
      provider,
      editor,
      path,
      open,
      () => {},
      registry.service,
    );
  }
  render(<Project />);
  fireEvent.click(screen.getByText("检查项目（当前语言）"));
  fireEvent.keyDown(await screen.findByText("第一条"), {
    key: "F4",
    code: "F4",
  });
  await screen.findByText("目标已变化，请重新检查");
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("下一页检查结果"));
  await screen.findByText("第二条");
  expect(screen.queryByText("目标已变化，请重新检查")).toBeNull();
  expect(screen.getByText("仅部分依赖")).toBeTruthy();
});

it.each(["C:\\workspace\\app.java", "C:\\workspace\\sub\\..\\App.java", "C:\\other\\App.java"])(
  "诊断路径 %s 不能借分隔符归一化附着到当前文件",
  async (foreign) => {
    const { content, diagnostics, query } = setup("bad()", ["diagnostics"], q =>
      Promise.resolve(page(q, [{
        op: "diagnostics", id: "foreign", location: { path: foreign, range: range(0, 3) },
        severity: "error", message: "其他文件", rule: "type", related: [], fixIds: [],
      }])),
    );
    await waitFor(() => expect(query).toHaveBeenCalled());
    await act(async () => { await query.mock.results[0]?.value; });
    expect(content.querySelector(".aaw-problem-error")).toBeNull();
    expect(diagnostics.mock.calls.every(call => call[0] === undefined)).toBe(true);
  },
);
