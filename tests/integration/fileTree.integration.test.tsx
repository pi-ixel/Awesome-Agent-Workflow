import { getAllByHint, findByHint } from "../helpers/hintQueries.ts";
import type { FileSearchPage, FileSearchSession, GitSnapshot } from "../../src/plugins/host/types.ts";
import { readTestLayout, useRightPanelStore } from "../helpers/layout.ts";
import { openAnnotation } from "../../src/plugins/project/conversation/ui/openAnnotation.ts";
import { createTestDocuments } from "../helpers/documents.ts";
import { Feedback, type FeedbackMessage } from "../../src/shared/ui/feedback.ts";
/**
 * 文件树全组件集成回归（FileTree + useFileTreeData + model + FileTreeList）：
 *
 * 用户复测症状（仓库根）：只渲染出一个未跟踪文件行、目录全部消失、
 * 行文字与吸顶目录文字重影。本测试用真实仓库根形状的载荷（Windows 反斜杠
 * 绝对路径、目录在前排序、混有未跟踪/修改 Git 状态）端到端验证：
 *
 * - 数据层：panelService.directory 的全部条目（目录 + 文件）都必须渲染为
 *   role=treeitem 行——构树不得丢目录；
 * - 渲染分支：仓库根 ≤100 行必须走静态分支（无 absolute 定位包装、容器高
 *   度不设 totalSize）；
 * - 定位：行不落在 top-0 绝对包装上（叠加/重影的 DOM 前提）。
 *
 * jsdom 无真实布局：定位断言走类名与内联样式；滚动几何由 store/回调解耦。
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComponentProps } from "react";
import { FileTree as DocumentFileTree } from "../../src/plugins/documents/ui/FileTree.tsx";
import { createGitHost } from "../../src/plugins/host/filesystem/git.ts";
import { panelService } from "../../src/plugins/host/filesystem/panelService.ts";
import { webviewStorage } from "../../src/plugins/host/service.ts";
import { pathKey } from "../../src/shared/panelPaths.ts";
import { parseWorkspaceFileReference } from "../../src/shared/workspaceFileReference.ts";

let documents: ReturnType<typeof createTestDocuments>;
const readGitStatus = createGitHost(() => false).status;
function FileTree(props: Omit<ComponentProps<typeof DocumentFileTree>, "documents">) {
  return <DocumentFileTree documents={documents} {...props} readGitStatus={readGitStatus} />;
}

/** 模拟 Rust panel_directory 的返回：反斜杠路径、目录在前、小写名称序。 */
function repoRootListing(): { entries: never[]; truncated: boolean } {
  const names: [string, boolean][] = [
    ["desktop", true],
    ["docs", true],
    ["src", true],
    ["tests", true],
    ["cli", true],
    ["contracts", true],
    ["dist", true],
    ["%TEMP%suite_wf.json", false],
    [".dockerignore", false],
    [".gitattributes", false],
    [".gitignore", false],
    [".zcodeignore", false],
    ["LICENSE", false],
    ["README.md", false],
    ["install.sh", false],
    ["nul", false],
    ["programAwesome-Agent-Workflowout_r1_experiments.json", false],
  ];
  return {
    entries: names.map(([name, directory]) => ({
      path: `D:\\program\\Awesome-Agent-Workflow\\${name}`,
      name,
      directory,
      symlink: false,
    })) as never[],
    truncated: false,
  };
}

const gitSnapshot: GitSnapshot = {
  repoRoot: "D:/program/Awesome-Agent-Workflow",
  branch: "feat/stream-pump-raf",
  changes: [
    {
      path: "programAwesome-Agent-Workflowout_r1_experiments.json",
      oldPath: null,
      source: "untracked",
      status: "未跟踪",
    },
    {
      path: "desktop/src/ui/right-panel/FileTree.tsx",
      oldPath: null,
      source: "unstaged",
      status: "修改",
    },
  ],
  watchPaths: [],
};

beforeEach(() => {
  vi.restoreAllMocks();
  documents = createTestDocuments();
  vi.spyOn(panelService, "directory").mockImplementation((path: string) => {
    if (
      path.replaceAll("\\", "/").replace(/\/{2,}/g, "/") ===
      "D:/program/Awesome-Agent-Workflow"
    ) {
      return Promise.resolve(repoRootListing() as never);
    }
    return Promise.resolve({ entries: [], truncated: false });
  });
  vi.spyOn(panelService, "gitStatus").mockResolvedValue(gitSnapshot);
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  vi.spyOn(panelService, "preview").mockResolvedValue({
    kind: "text",
    content: "预览正文内容",
    bytes: 18,
    mime: "",
  });
});

afterEach(() => documents.dispose());

describe("文件树仓库根集成", () => {
  it("选中的文件和目录用 Ctrl+C 写入结构化剪贴板", async () => {
    const write = vi
      .fn<(reference: string, path: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    const root = "D:/program/Awesome-Agent-Workflow";
    const clipboard = {
      write,
      read: () => Promise.resolve({ reference: null, paths: [] }),
      listenDrop: () => Promise.resolve(() => {}),
    };
    render(
      <DocumentFileTree
        root={root}
        onOpen={() => {}}
        documents={{ ...documents, fileClipboard: clipboard }}
        readGitStatus={readGitStatus}
      />,
    );
    const file = await screen.findByText("README.md");
    const directory = await screen.findByText("docs");
    fireEvent.keyDown(file.closest("[role=treeitem]")!, {
      key: "c",
      ctrlKey: true,
    });
    fireEvent.keyDown(directory.closest("[role=treeitem]")!, {
      key: "c",
      ctrlKey: true,
    });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(
      write.mock.calls.map(([raw, path]) => {
        const reference = parseWorkspaceFileReference(raw);
        return [
          reference?.type,
          reference?.name,
          pathKey(reference?.path ?? ""),
          pathKey(path),
        ];
      }),
    ).toEqual([
      [
        "file",
        "README.md",
        pathKey(`${root}/README.md`),
        pathKey(`${root}/README.md`),
      ],
      ["directory", "docs", pathKey(`${root}/docs`), pathKey(`${root}/docs`)],
    ]);
  });

  it("本地搜索先显示首批匹配，改词复用扫描并丢弃迟到的结果", async () => {
    const root = "D:/program/Awesome-Agent-Workflow";
    const close = vi.fn().mockResolvedValue(undefined);
    const match = (name: string) => ({
      path: `${root}/${name}`,
      relativePath: name,
      directory: false,
    });
    let resolveLate!: (page: FileSearchPage) => void;
    const late = new Promise<FileSearchPage>((resolve) => {
      resolveLate = resolve;
    });
    const page = vi.fn<FileSearchSession["page"]>((query, cursor) => {
      if (query === "h") {
        return cursor > 0
          ? late
          : Promise.resolve({
              entries: [match("history.ts")],
              next: 1,
              more: false,
              done: false,
              notice: null,
            });
      }
      return Promise.resolve({
        entries: [match("demo.html")],
        next: 2,
        more: false,
        done: true,
        notice: "部分目录读取失败，搜索结果不完整。",
      });
    });
    const open = vi.fn().mockResolvedValue({ page, close });
    documents.openFileSearch = open;
    render(<FileTree root={root} onOpen={() => {}} />);
    const search = screen.getByRole("searchbox", { name: "搜索文件" });
    fireEvent.change(search, { target: { value: "h" } });
    expect(screen.getByRole("status", { name: "正在搜索文件" })).toBeVisible();
    expect(screen.queryByText("没有匹配的文件。")).not.toBeInTheDocument();
    expect(await screen.findByText("history.ts")).toBeVisible();
    await waitFor(() => expect(page).toHaveBeenCalledWith("h", 1));
    expect(screen.getByRole("status", { name: "正在搜索文件" })).toBeVisible();
    fireEvent.change(search, { target: { value: "HTML" } });
    expect(await screen.findByText("demo.html")).toBeVisible();
    expect(page).toHaveBeenCalledWith("html", 0);
    expect(screen.queryByRole("status", { name: "正在搜索文件" })).not.toBeInTheDocument();
    expect(screen.getByText("部分目录读取失败，搜索结果不完整。")).toBeVisible();
    await act(async () => {
      resolveLate({
        entries: [match("late.ts")],
        next: 2,
        more: false,
        done: true,
        notice: null,
      });
      await late;
    });
    expect(screen.queryByText("late.ts")).not.toBeInTheDocument();
    expect(open).toHaveBeenCalledExactlyOnceWith(root);
    fireEvent.click(screen.getByRole("button", { name: "清空文件搜索" }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it("搜索完成才判定零结果，刷新重建索引并释放旧搜索", async () => {
    const root = "D:/program/Awesome-Agent-Workflow";
    const close = vi.fn().mockResolvedValue(undefined);
    let finish!: (page: FileSearchPage) => void;
    const pending = new Promise<FileSearchPage>((resolve) => {
      finish = resolve;
    });
    const page = vi.fn<FileSearchSession["page"]>().mockReturnValueOnce(pending);
    page.mockResolvedValue({
      entries: [],
      next: 21_000,
      more: false,
      done: true,
      notice: "部分目录超过 24 层，搜索结果不完整。",
    });
    const open = vi.fn().mockResolvedValue({ page, close });
    documents.openFileSearch = open;
    const { unmount } = render(<FileTree root={root} onOpen={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索文件" }), {
      target: { value: "missing" },
    });
    await waitFor(() => expect(page).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("没有匹配的文件。")).not.toBeInTheDocument();
    await act(async () => {
      finish({ entries: [], next: 1, more: false, done: true, notice: null });
      await pending;
    });
    expect(screen.getByText("没有匹配的文件。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "刷新文件树" }));
    expect(await screen.findByText("部分目录超过 24 层，搜索结果不完整。")).toBeVisible();
    expect(open).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    unmount();
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  });

  it("顶部菜单打开项目目录，与右键定位条目的动作区分", async () => {
    const open = vi.spyOn(documents, "openInFileManager").mockResolvedValue();
    const root = "D:/program/Awesome-Agent-Workflow";
    render(<FileTree root={root} onOpen={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /在.*中打开/ }));
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(root, "open-directory"));
  });

  it("行内追溯默认关闭，开启后可从行号旁跳转到提交",async()=>{
    const root="D:/program/Awesome-Agent-Workflow";
    const hash="a".repeat(40);
    const openGitHistory=vi.fn();
    const readBlame=vi.fn().mockResolvedValue([{id:hash,author:"Ming",text:"预览正文内容"}]);
    render(<FileTree root={root} readBlame={readBlame} openGitHistory={openGitHistory} onOpen={()=>{}} latestFileTabPath={root+"/LICENSE"}/>);
    await screen.findByLabelText("文件源码");
    expect(readBlame).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button",{name:"更多"})[0]!);
    fireEvent.click(await screen.findByText("行内追溯"));
    const author=await screen.findByText(/Ming/);
    expect(author.closest("[data-code-gutter-line]")).toHaveAttribute("data-code-gutter-line", "1");
    fireEvent.click(author);
    expect(openGitHistory).toHaveBeenCalledWith(root,"LICENSE",false,hash);
  });
  it("编辑器更多菜单仅点击逐行追溯时请求 Git",async()=>{
    const openGitHistory=vi.fn();
    const root="D:/program/Awesome-Agent-Workflow";
    render(<FileTree root={root} openGitHistory={openGitHistory} onOpen={()=>{}} latestFileTabPath={root+"/LICENSE"}/>);
    await screen.findByLabelText("文件路径");
    expect(openGitHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button",{name:"更多"})[0]!);
    fireEvent.click(await screen.findByRole("menuitem",{name:"逐行追溯"}));
    expect(openGitHistory).toHaveBeenCalledWith(root,"LICENSE",true);
  });
  it("本地文件可通过 Git 子菜单打开文件历史",async()=>{
    const openGitHistory=vi.fn();
    const root="D:/program/Awesome-Agent-Workflow";
    render(<FileTree root={root} openGitHistory={openGitHistory} onOpen={()=>{}}/>);
    const entry=await findByHint(document.body,"LICENSE");
    fireEvent.contextMenu(entry.closest('[role="treeitem"]')!,{clientX:30,clientY:50});
    fireEvent.click(await screen.findByRole("menuitem",{name:/Git/}));
    fireEvent.click(await screen.findByRole("menuitem",{name:"文件历史"}));
    expect(openGitHistory).toHaveBeenCalledWith(root,"LICENSE");
  });
  it.each(["desktop", "LICENSE"])("右键显示 %s 时定位并选中条目，不进入目录或启动文件", async (name) => {
    const open = vi.spyOn(documents, "openInFileManager").mockResolvedValue();
    render(<FileTree root="D:/program/Awesome-Agent-Workflow" onOpen={() => {}} />);
    const entry = await findByHint(document.body, name);
    fireEvent.contextMenu(entry.closest('[role="treeitem"]')!, { clientX: 30, clientY: 50 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /在.*中显示/ }));
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(
      `D:\\program\\Awesome-Agent-Workflow\\${name}`, "reveal",
    ));
  });

  it("定位失败保留原生错误原因，不只显示笼统提示", async () => {
    const notify = vi.fn<(input: FeedbackMessage) => void>();
    vi.spyOn(documents, "openInFileManager").mockRejectedValue("opener.open_path not allowed");
    render(<Feedback.Provider value={notify}>
      <FileTree root="D:/program/Awesome-Agent-Workflow" onOpen={() => {}} />
    </Feedback.Provider>);
    const entry = await findByHint(document.body, "desktop");
    fireEvent.contextMenu(entry.closest('[role="treeitem"]')!, { clientX: 30, clientY: 50 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /在.*中显示/ }));
    await waitFor(() => {
      const failure = notify.mock.calls.find(([input]) => input.variant === "danger")?.[0];
      expect(failure?.message).toContain("opener.open_path not allowed");
    });
  });

  it("撤销 Git 查询时丢弃旧响应，并在服务重装后读新状态", async () => {
    const root = "D:/program/Awesome-Agent-Workflow";
    let finish!: (status: GitSnapshot) => void;
    const delayed = new Promise<GitSnapshot>((resolve) => {
      finish = resolve;
    });
    const oldStatus = vi.fn(() => delayed);
    const view = render(
      <DocumentFileTree documents={documents} root={root} onOpen={() => {}} readGitStatus={oldStatus} />,
    );
    await waitFor(() => expect(oldStatus).toHaveBeenCalledWith(root));

    view.rerender(<DocumentFileTree documents={documents} root={root} onOpen={() => {}} />);
    await act(async () => {
      finish(gitSnapshot);
      await delayed;
    });
    expect(
      screen.queryByRole("button", { name: "仅显示变更文件" }),
    ).not.toBeInTheDocument();

    const newStatus = vi.fn(() => Promise.resolve(gitSnapshot));
    view.rerender(
      <DocumentFileTree documents={documents} root={root} onOpen={() => {}} readGitStatus={newStatus} />,
    );
    expect(
      await screen.findByRole("button", { name: "仅显示变更文件" }),
    ).toBeInTheDocument();
    expect(newStatus).toHaveBeenCalledWith(root);
  });

  it("文件树刷新期间卸载 Git 后不再调用旧查询", async () => {
    const root = "D:/program/Awesome-Agent-Workflow";
    const oldStatus = vi.fn(() => Promise.resolve(gitSnapshot));
    const view = render(
      <DocumentFileTree documents={documents} root={root} onOpen={() => {}} readGitStatus={oldStatus} />,
    );
    await screen.findByRole("button", { name: "仅显示变更文件" });
    await findByHint(document.body, "desktop");

    let finish!: (listing: ReturnType<typeof repoRootListing>) => void;
    const delayed = new Promise<ReturnType<typeof repoRootListing>>((resolve) => {
      finish = resolve;
    });
    const directory = vi.mocked(panelService.directory);
    directory.mockClear();
    directory.mockReturnValueOnce(delayed);
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(directory).toHaveBeenCalledWith(root, expect.any(Function)));

    view.rerender(<DocumentFileTree documents={documents} root={root} onOpen={() => {}} />);
    await act(async () => {
      finish(repoRootListing());
      await delayed;
    });
    expect(oldStatus).toHaveBeenCalledTimes(1);
  });

  it.each(["left", "right"] as const)("%s 目录分隔线实时跟手，松手后恢复比例宽度", async (treePosition) => {
    const direction = treePosition === "left" ? 1 : -1;
    const root = `D:/resize/${treePosition}`;
    const view = render(<FileTree root={root} treePosition={treePosition} onOpen={() => {}} />);
    try {
      const divider = screen.getByRole("separator", { name: "调整目录列宽度" });
      const row = divider.parentElement!;
      const column = divider.previousElementSibling as HTMLElement;
      Object.defineProperty(row, "clientWidth", { value: 1000 });
      Object.defineProperty(column, "clientWidth", { value: 250 });
      Object.defineProperty(divider, "setPointerCapture", { value: vi.fn() });
      fireEvent.pointerDown(divider, { button: 0, clientX: 250, isPrimary: true, pointerId: 1 });
      fireEvent.pointerMove(divider, { clientX: 250 + 100 * direction, pointerId: 1 });
      const preview = () => column.style.getPropertyValue("--file-tree-preview-width");
      await waitFor(() => expect(preview()).toBe("350px"));
      fireEvent.pointerMove(divider, { clientX: 250 + 140 * direction, pointerId: 1 });
      fireEvent.pointerUp(divider, { clientX: 250 + 140 * direction, pointerId: 1 });
      expect(preview()).toBe("");
      expect(JSON.parse(webviewStorage.getItem(`aaw-desktop/file-split/${pathKey(root)}`)!)).toEqual({
        ratio: 0.39,
        visible: true,
      });
      // 松手并保存比例后，未执行的预览帧不能再写入像素宽度。
      await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      expect(preview()).toBe("");
    } finally {
      view.unmount();
    }
  });
  it("根目录全部条目渲染为行：目录不丢、垃圾文件与正常文件并存", async () => {
    render(
      <FileTree
        root={"D:\\program\\Awesome-Agent-Workflow"}
        onOpen={() => {}}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByRole("tree", { name: "Awesome-Agent-Workflow" }),
      ).toBeInTheDocument();
    });
    const tree = screen.getByRole("tree", { name: "Awesome-Agent-Workflow" });
    await waitFor(() => {
      expect(tree.querySelectorAll('[role="treeitem"]')).toHaveLength(17);
    });
    // 目录行存在（症状「目录全部消失」的数据层反证）
    for (const name of ["desktop", "docs", "src", "tests"]) {
      expect(getAllByHint(document.body, name)[0]).toBeDefined();
    }
    // 垃圾文件行存在（用户可见的那一行）
    expect(
      getAllByHint(document.body,
        "programAwesome-Agent-Workflowout_r1_experiments.json",
      )[0],
    ).toBeDefined();
  });

  it("≤100 行走静态分支：行不在绝对定位包装上，容器高度不取 totalSize", async () => {
    render(
      <FileTree
        root={"D:\\program\\Awesome-Agent-Workflow"}
        onOpen={() => {}}
      />,
    );
    const tree = await screen.findByRole("tree", {
      name: "Awesome-Agent-Workflow",
    });
    await waitFor(() => {
      expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(17);
    });
    // 静态分支：行包装 = w-full px-1 流式容器内的 w-full 行
    expect(tree.className).not.toContain("px-1");
    expect(tree.firstElementChild?.className).toContain("px-1");
    for (const wrapper of Array.from(tree.firstElementChild!.children)) {
      expect(wrapper.className).not.toContain("absolute");
      expect(wrapper.className).not.toContain("top-0");
      expect((wrapper as HTMLElement).style.transform).toBe("");
    }
    // 容器高度未取 totalSize（虚拟分支才会设 px 高度）
    expect(tree.style.height).toBe("");
  });

  it("点击目录行触发子目录加载，目录不会从树中消失", async () => {
    render(
      <FileTree
        root={"D:\\program\\Awesome-Agent-Workflow"}
        onOpen={() => {}}
      />,
    );
    const tree = await screen.findByRole("tree", {
      name: "Awesome-Agent-Workflow",
    });
    await waitFor(() => {
      expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(17);
    });
    const desktop = getAllByHint(document.body, "desktop")[0]!;
    fireEvent.click(desktop);
    await waitFor(() => {
      expect(
        vi
          .mocked(panelService.directory)
          .mock.calls.some(([path]) =>
            path.replace(/\\/g, "/").endsWith("/desktop"),
          ),
      ).toBe(true);
    });
  });

  it(">100 行走虚拟分支：渲染行带互异的 translateY，容器高度取 totalSize", async () => {
    // jsdom 视口 0 高时虚拟器返回空窗口：桩定视口高让窗口化真实发生
    const prototype = HTMLElement.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, "clientHeight");
    Object.defineProperty(prototype, "clientHeight", {
      configurable: true,
      value: 392,
    });
    try {
      const entries = Array.from({ length: 150 }, (_, index) => ({
        path: `D:\\program\\Awesome-Agent-Workflow\\file-${String(index).padStart(3, "0")}.ts`,
        name: `file-${String(index).padStart(3, "0")}.ts`,
        directory: false,
        symlink: false,
      }));
      vi.spyOn(panelService, "directory").mockResolvedValue({
        entries,
        truncated: false,
      });
      render(
        <FileTree
          root={"D:\\program\\Awesome-Agent-Workflow"}
          onOpen={() => {}}
        />,
      );
      const tree = await screen.findByRole("tree", {
        name: "Awesome-Agent-Workflow",
      });
      await waitFor(() => {
        const rows = tree.querySelectorAll('[role="treeitem"]');
        // 视口 392px = 14 行 + overscan 12：窗口行远少于 150，
        // 但绝不能把 150 行全部渲染，也不能一个都不渲染
        expect(rows.length).toBeGreaterThan(1);
        expect(rows.length).toBeLessThan(150);
      });
      const wrappers = Array.from(tree.children) as HTMLElement[];
      const offsets = wrappers.map((wrapper) => wrapper.style.transform);
      // 行必须落在互异的 translateY 上（叠加 = 全 0 的坍缩形态）
      expect(new Set(offsets).size).toBe(offsets.length);
      expect(
        wrappers.every((wrapper) => wrapper.className.includes("absolute")),
      ).toBe(true);
      expect(tree.style.height).toBe("4200px");
    } finally {
      if (original) Object.defineProperty(prototype, "clientHeight", original);
      else
        delete (prototype as unknown as Record<string, unknown>)[
          "clientHeight"
        ];
    }
  });

  it("点击文件行：并列预览区换内容，树保持完整、选中行呈 pill、不外开 tab", async () => {
    const onOpen = vi.fn();
    render(
      <FileTree root={"D:\\program\\Awesome-Agent-Workflow"} onOpen={onOpen} />,
    );
    const tree = await screen.findByRole("tree", {
      name: "Awesome-Agent-Workflow",
    });
    await waitFor(() => {
      expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(17);
    });
    const pane = screen.getByLabelText("预览区");
    // 未选中文件：空态；头部行常驻显「文件」标题（ZCode 图2 形态）
    expect(pane.textContent).toContain("从目录中选择一个文件");
    expect(
      document.querySelector("[data-file-manager-header]")?.textContent,
    ).toBe("文件");
    // 搜索框在树列模组内（头部行内无搜索框）
    expect(
      document
        .querySelector("[data-file-manager-header]")
        ?.querySelector("input"),
    ).toBeNull();
    const search = screen.getByRole("searchbox", { name: "搜索文件" });
    fireEvent.change(search, { target: { value: "experiments" } });
    expect(search).toHaveValue("experiments");
    fireEvent.click(screen.getByRole("button", { name: "清空文件搜索" }));
    expect(search).toHaveValue("");
    const junk = getAllByHint(document.body,
      "programAwesome-Agent-Workflowout_r1_experiments.json",
    )[0]!;
    fireEvent.click(junk);
    // 面包屑 portal 到面板级行（项目名 > 文件名）；正文留在预览区
    await waitFor(() => {
      expect(
        document.querySelector("[data-file-manager-header]")?.textContent,
      ).toContain("programAwesome-Agent-Workflowout_r1_experiments.json");
    });
    expect(
      document.querySelector("[data-file-manager-header]")?.textContent,
    ).toContain("Awesome-Agent-Workflow");
    expect(pane.textContent).toContain("预览正文内容");
    // 树保持完整（不遮挡、不替换），选中行呈灰色 pill
    expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(17);
    expect(junk).toHaveAttribute("aria-selected", "true");
    // 预览区无关闭钮（关闭路径 = 顶栏分段开关）
    expect(screen.queryByRole("button", { name: /关闭/ })).toBeNull();
    // 树内点击不再外开 tab（无 tab 芯片形态的来源）
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("预览面包屑点击目录层级：树展开并选中该目录，预览内容不换", async () => {
    const rootPath = "D:/program/Awesome-Agent-Workflow";
    vi.spyOn(panelService, "directory").mockImplementation((path: string) => {
      const normalized = path.replaceAll("\\", "/").replace(/\/{2,}/g, "/");
      if (normalized === rootPath) {
        return Promise.resolve(repoRootListing() as never);
      }
      if (normalized === `${rootPath}/desktop`) {
        return Promise.resolve({
          entries: [
            {
              path: "D:\\program\\Awesome-Agent-Workflow\\desktop\\src",
              name: "src",
              directory: true,
              symlink: false,
            },
            {
              path: "D:\\program\\Awesome-Agent-Workflow\\desktop\\package.json",
              name: "package.json",
              directory: false,
              symlink: false,
            },
          ],
          truncated: false,
        } as never);
      }
      return Promise.resolve({ entries: [], truncated: false });
    });
    render(
      <FileTree
        root={"D:\\program\\Awesome-Agent-Workflow"}
        onOpen={() => {}}
      />,
    );
    const tree = await screen.findByRole("tree", {
      name: "Awesome-Agent-Workflow",
    });
    await waitFor(() => {
      expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(17);
    });
    fireEvent.click(getAllByHint(document.body, "desktop")[0]!);
    await waitFor(() => {
      expect(getAllByHint(document.body, "desktop/package.json")[0]).toBeDefined();
    });
    fireEvent.click(getAllByHint(document.body, "desktop/package.json")[0]!);
    const pane = screen.getByLabelText("预览区");
    await waitFor(() => {
      expect(pane.textContent).toContain("预览正文内容");
    });
    // 面包屑：Awesome-Agent-Workflow > desktop > package.json；点 desktop 层级
    fireEvent.click(
      within(
        document.querySelector("[data-file-manager-header]") as HTMLElement,
      ).getByRole("button", { name: "desktop" }),
    );
    // 树中 desktop 行被选中（pill），预览内容保持
    await waitFor(() => {
      const tree = screen.getByRole("tree", { name: "Awesome-Agent-Workflow" });
      expect(getAllByHint(tree, "desktop")[0]).toHaveAttribute("aria-selected", "true");
    });
    expect(pane.textContent).toContain("预览正文内容");
  });

  it("滚动后吸顶目录条出现且列表带顶部遮罩（分组头不与行重影的前提）", async () => {
    // desktop/ 子目录载荷：展开后滚动，探针行才有祖先目录可吸顶
    vi.spyOn(panelService, "directory").mockImplementation((path: string) => {
      const normalized = path.replaceAll("\\", "/").replace(/\/{2,}/g, "/");
      if (normalized === "D:/program/Awesome-Agent-Workflow/desktop") {
        return Promise.resolve({
          entries: [
            {
              path: "D:\\...\\desktop\\src",
              name: "src",
              directory: true,
              symlink: false,
            },
            {
              path: "D:\\...\\desktop\\tests",
              name: "tests",
              directory: true,
              symlink: false,
            },
            {
              path: "D:\\...\\desktop\\package.json",
              name: "package.json",
              directory: false,
              symlink: false,
            },
          ],
          truncated: false,
        } as never);
      }
      if (
        normalized === "D:/program/Awesome-Agent-Workflow" ||
        normalized.startsWith("D:/program/Awesome-Agent-Workflow/desktop/")
      ) {
        return Promise.resolve(repoRootListing() as never);
      }
      return Promise.resolve({ entries: [], truncated: false });
    });
    render(
      <FileTree
        root={"D:\\program\\Awesome-Agent-Workflow"}
        onOpen={() => {}}
      />,
    );
    const tree = await screen.findByRole("tree", {
      name: "Awesome-Agent-Workflow",
    });
    await waitFor(() => {
      expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(17);
    });
    fireEvent.click(getAllByHint(document.body, "desktop")[0]!);
    await waitFor(() => {
      expect(getAllByHint(document.body, "package.json")[0]).toBeDefined();
    });
    // 桩定滚动几何（jsdom 无布局），滚过 3 行（3×28px）触发吸顶
    const scrollNode = tree.closest("div.h-full") as HTMLElement;
    Object.defineProperty(scrollNode, "scrollHeight", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      value: 400,
      configurable: true,
    });
    scrollNode.scrollTop = 84;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      const overlay = scrollNode.querySelector(".sticky.top-0");
      expect(overlay).not.toBeNull();
      // 分组头显示的是祖先目录行
      expect(overlay!.textContent).toContain("desktop");
      // 列表带顶部遮罩：真实布局下遮住吸顶层下经过的原行（防重影）
      const listStyle = tree.style;
      expect(
        listStyle.getPropertyValue("-webkit-mask-image") ||
          listStyle.webkitMaskImage,
      ).toContain("linear-gradient");
    });
  });
});

it("批注在文件工具内定位，连续跳转不新建文件页签", async () => {
  const root = "D:/program/Awesome-Agent-Workflow";
  const a = {
    id: "nav",
    project: root,
    path: root + "/README.md",
    source: true,
    quote: "预览正文内容",
    prefix: "",
    suffix: "",
    offset: 0,
    revision: "old",
    startLine: 1,
    endLine: 1,
    comment: "",
  };
  useRightPanelStore.setState({ projects: {} });
  render(<FileTree root={root} onOpen={() => {}} />);
  const layout = readTestLayout();
  const target = {};
  const navigation = {
    layout,
    documents,
    currentTarget: () => target,
    openFileTree: (path: string, onOpened?: () => void) =>
      layout.panels.getState().openTab(path, { id: "files", kind: "files" }, undefined, onOpened),
    isCurrent: () => true,
  };
  const before = documents.annotationNavigation.getState();
  act(() => openAnnotation({...navigation, openFileTree: () => {}}, a, false));
  expect(documents.annotationNavigation.getState()).toBe(before);
  act(() => openAnnotation(navigation, a, false));
  await waitFor(() =>
    expect(panelService.preview).toHaveBeenCalledWith(a.path),
  );
  const calls = vi.mocked(panelService.preview).mock.calls.length;
  act(() => openAnnotation(navigation, a, false));
  await waitFor(() =>
    expect(vi.mocked(panelService.preview).mock.calls.length).toBeGreaterThan(
      calls,
    ),
  );
  const panel = Object.values(useRightPanelStore.getState().projects)[0]!;
  expect(panel.tabs.filter((tab) => tab.kind === "file")).toHaveLength(0);
  expect(panel.tabs.filter((tab) => tab.kind === "files")).toHaveLength(1);
  expect(documents.annotationNavigation.getState()?.target).toBe(target);
});

vi.mock(import("../../src/plugins/workbench/ui/bindings/layoutView.ts"), async (original) => {
  const { layoutViewFixture } = await import("../helpers/layout.ts");
  return { ...(await original()), ...layoutViewFixture() };
});
