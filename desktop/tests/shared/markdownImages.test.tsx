import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MarkdownView } from "../../src/shared/ui/MarkdownView";
import { MarkdownSystemBrowser } from "../../src/shared/ui/markdown/systemBrowser.ts";
import { Feedback } from "../../src/shared/ui/feedback.ts";

it("独立页面打开失败时提示用户，不会尝试后台项目或外部协议", async () => {
  const notify = vi.fn();
  const system = vi.fn().mockRejectedValue(new Error("无法启动"));
  const project = vi.fn();
  const verify = vi
    .fn()
    .mockResolvedValue({ kind: "file", path: "D:/repo/main.ts" });
  render(
    <Feedback.Provider value={notify}>
      <MarkdownSystemBrowser.Provider value={system}>
        <MarkdownView
          text="[报告](https://example.test/report) [邮件](mailto:me@example.test) [源码](./main.ts)"
          replyFiles={{ root: "D:/repo", verify, open: project }}
          onOpenExternal={project}
        />
      </MarkdownSystemBrowser.Provider>
    </Feedback.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "报告" }));
  await waitFor(() =>
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      variant: "danger",
      message: "无法用系统浏览器打开链接",
    }),
  );
  expect(screen.queryByRole("button", { name: "邮件" })).toBeNull();
  expect(screen.queryByRole("button", { name: "源码" })).toBeNull();
  expect(system).toHaveBeenCalledExactlyOnceWith("https://example.test/report");
  expect(verify).not.toHaveBeenCalled();
  expect(project).not.toHaveBeenCalled();
});

it("only links verified reply paths and opens the canonical file at its line", async () => {
  const root = "D:/repo/.worktrees/task";
  const open = vi.fn();
  const external = vi.fn(() => Promise.resolve());
  const verify = vi.fn((_root: string, path: string) =>
    Promise.resolve(
      path === root + "/src/main.ts" || path === root + "/README.md"
        ? { path, kind: "file" as const }
        : null,
    ),
  );
  render(
    <MarkdownView
      text={
        "看 [入口](src/main.ts#L12) 和 `README.md:8`，缺失 `src/missing.ts`，越界 [上级](../README.md)，外链 [文档](https://example.test/)。\n\n~~~ts\nsrc/snippet.ts\n~~~"
      }
      fileRoot="D:/repo"
      replyFiles={{ root, verify, open }}
      onOpenFile={open}
      onOpenExternal={external}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "入口" }),
  ).not.toBeInTheDocument();
  const entrance = await screen.findByRole("button", { name: "入口" });
  fireEvent.click(entrance);
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith(root + "/src/main.ts", 12, entrance),
  );
  fireEvent.click(await screen.findByRole("button", { name: "README.md:8" }));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith(
      root + "/README.md",
      8,
      expect.any(HTMLElement),
    ),
  );
  expect(screen.getByText("src/missing.ts")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "src/missing.ts" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "上级" }),
  ).not.toBeInTheDocument();
  expect(verify).not.toHaveBeenCalledWith(root, root + "/src/snippet.ts");
  expect(
    verify.mock.calls.every(
      ([cwd, path]) => cwd === root && path.startsWith(root + "/"),
    ),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "文档" }));
  expect(external).toHaveBeenCalledWith("https://example.test/");
});

it("checks inline and bare absolute paths before linking them", async () => {
  const verify = vi.fn((_root: string, path: string) =>
    Promise.resolve(
      path.endsWith(".html") ? null : { path, kind: "file" as const },
    ),
  );
  const openAbsolute = vi.fn();
  render(
    <MarkdownView
      text={[
        "打开 `D:\\outside\\with space\\demo.md:12:3`",
        "或 `D:/reports/100%/demo.md#L5`",
        "以及 `/home/user/note.md`。",
        "原样保留 D:\\outside\\plain.md 和 `start demo.html`。",
      ].join(" ")}
      replyFiles={{ root: "D:/repo", verify, open: openAbsolute }}
    />,
  );
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "demo.md" })).toHaveLength(2),
  );
  const [first, second] = screen.getAllByRole("button", { name: "demo.md" });
  expect(first).toHaveAttribute("data-hint", "D:/outside/with space/demo.md");
  expect(second).toHaveAttribute("data-hint", "D:/reports/100%/demo.md");
  expect(verify.mock.calls.map(([, path]) => path)).toEqual([
    "D:/outside/with space/demo.md",
    "D:/reports/100%/demo.md",
    "/home/user/note.md",
    "D:/outside/plain.md",
  ]);
  fireEvent.click(first!);
  fireEvent.click(second!);
  fireEvent.click(screen.getByRole("button", { name: "note.md" }));
  expect(openAbsolute.mock.calls).toEqual([
    ["D:/outside/with space/demo.md", 12, first],
    ["D:/reports/100%/demo.md", 5, second],
    ["/home/user/note.md", undefined, expect.any(HTMLElement)],
  ]);
  expect(
    screen.getByRole("button", { name: "D:\\outside\\plain.md" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: /start demo\.html/ })).toBeNull();
});

it("opens only standalone text block paths, preserving their text and line numbers", async () => {
  const root = "D:/repo";
  const open = vi.fn();
  const verify = vi.fn((_root: string, path: string) =>
    Promise.resolve(
      path === root + "/src/main.ts" || path === "/home/user/note.md"
        ? { path, kind: "file" as const }
        : path === root + "/docs" || path === "D:/outside/Project Files"
          ? { path, kind: "directory" as const }
          : null,
    ),
  );
  const body = [
    "  src/main.ts:42:3  ",
    "D:\\outside\\Project Files",
    "/home/user/note.md#L5",
    "https://example.test/readme",
    "cat ./src/main.ts",
    "/home/user/note.md --help",
    "看看 src/main.ts",
    "../outside.md",
    "src/missing.ts",
  ].join("\n");
  const { container } = render(
    <MarkdownView
      text={`~~~text\n${body}\n~~~\n\n~~~\n./docs/\n~~~\n\n~~~ts\nD:/outside/source.ts\n~~~`}
      replyFiles={{ root, verify, open }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "src/main.ts:42:3" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "D:\\outside\\Project Files" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "/home/user/note.md#L5" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "./docs/" }));
  expect(open.mock.calls).toEqual([
    [root + "/src/main.ts", 42, expect.any(HTMLElement)],
    ["D:/outside/Project Files", undefined, expect.any(HTMLElement)],
    ["/home/user/note.md", 5, expect.any(HTMLElement)],
    [root + "/docs", undefined, expect.any(HTMLElement)],
  ]);
  expect(verify.mock.calls.map(([, path]) => path)).toEqual([
    root + "/src/main.ts",
    "D:/outside/Project Files",
    "/home/user/note.md",
    root + "/src/missing.ts",
    root + "/docs",
  ]);
  expect(container.querySelector("pre code")?.textContent).toBe(body);
  expect(
    screen.queryByRole("button", {
      name: /missing|example|outside.md|--help|source.ts/,
    }),
  ).not.toBeInTheDocument();
});

it("waits until the reply finishes to check paths in a text block", async () => {
  const root = "D:/repo";
  const path = root + "/src/main.ts";
  const open = vi.fn();
  const verify = vi.fn(() => Promise.resolve({ path, kind: "file" as const }));
  const replyFiles = { root, verify, open };
  const text = "~~~text\nsrc/main.ts:7\n~~~";
  const { rerender } = render(
    <MarkdownView text={text} replyFiles={replyFiles} streaming />,
  );
  expect(screen.getByText("src/main.ts:7")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "src/main.ts:7" }),
  ).not.toBeInTheDocument();
  expect(verify).not.toHaveBeenCalled();
  rerender(<MarkdownView text={text} replyFiles={replyFiles} />);
  fireEvent.click(await screen.findByRole("button", { name: "src/main.ts:7" }));
  expect(open).toHaveBeenCalledWith(path, 7, expect.any(HTMLElement));
});

it("keeps POSIX and file URL targets absolute and ignores standalone symbols", async () => {
  const root = "D:/repo";
  const open =
    vi.fn<(path: string, line?: number, anchor?: HTMLElement) => void>();
  const verify = vi.fn((_root: string, path: string) =>
    Promise.resolve({ path, kind: "file" as const }),
  );
  render(
    <MarkdownView
      fileRoot={root}
      text={[
        '普通正文 src/main.ts:3、README.md、./Makefile 和 "D:/Some Folder/note.md"。',
        "[POSIX 路径](/home/user/note.md#L8) [file URI](file:///home/user/note.md#L12)",
        "[无效](/) [当前](.) [上级](..) `/` `..` `https://example.test/path`",
        "~~~text\n/\n.\n..\n~~~",
      ].join("\n\n")}
      replyFiles={{ root, verify, open }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "POSIX 路径" }));
  fireEvent.click(await screen.findByRole("button", { name: "file URI" }));
  fireEvent.click(await screen.findByRole("button", { name: "src/main.ts:3" }));
  expect(open.mock.calls.map(([path, line]) => [path, line])).toEqual([
    ["/home/user/note.md", 8],
    ["/home/user/note.md", 12],
    [root + "/src/main.ts", 3],
  ]);
  expect(verify.mock.calls.map(([, path]) => path)).toEqual([
    root + "/src/main.ts",
    root + "/README.md",
    root + "/Makefile",
    "D:/Some Folder/note.md",
    "/home/user/note.md",
  ]);
  expect(
    screen.queryByRole("button", { name: /无效|当前|上级|^\/$|example/ }),
  ).toBeNull();
});

it("waits for visibility and completed streaming paragraphs and deduplicates checks", async () => {
  const observed = new Map<Element, IntersectionObserverCallback>();
  class Observer {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      observed.set(target, this.callback);
    }
    unobserve(target: Element) {
      observed.delete(target);
    }
    disconnect() {
      observed.clear();
    }
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  const root = "D:/repo";
  const open = vi.fn();
  const verify = vi.fn((_root: string, path: string) =>
    Promise.resolve({ path, kind: "file" as const }),
  );
  const replyFiles = { root, open, verify };
  const view = render(
    <MarkdownView
      text={"第一段 src/main.ts 与 src/main.ts\n\n第二段 docs/chang"}
      replyFiles={replyFiles}
      streaming
    />,
  );
  try {
    expect(verify).not.toHaveBeenCalled();
    const pending = [...observed].filter(
      ([target]) => target.textContent === "src/main.ts",
    );
    expect(pending).toHaveLength(2);
    expect(
      [...observed].some(([target]) => target.textContent === "docs/chang"),
    ).toBe(false);
    act(() => {
      for (const [target, callback] of pending)
        callback(
          [{ target, isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
    });
    expect(
      await screen.findAllByRole("button", { name: "src/main.ts" }),
    ).toHaveLength(2);
    expect(verify).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("leaves an existing reference as text if the file disappears before the click", async () => {
  const root = "D:/repo";
  const open = vi.fn(() => Promise.reject(new Error("文件已不存在")));
  const verify = vi
    .fn<
      (
        _root: string,
        path: string,
      ) => Promise<{ path: string; kind: "file" } | null>
    >()
    .mockResolvedValueOnce({ path: root + "/README.md", kind: "file" })
    .mockResolvedValue(null);
  render(
    <MarkdownView
      text={"[说明](./README.md)"}
      replyFiles={{ root, verify, open }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "说明" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "说明" }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText("说明")).toBeVisible();
  expect(open).toHaveBeenCalledWith(
    root + "/README.md",
    undefined,
    expect.any(HTMLElement),
  );
});

it("流式代码围栏成形后才挂载代码工具，已完成正文保留", () => {
  const prose = "## 说明\n\n先看正文。\n\n";
  const open = prose + "~~~typescript\nconst answer = 42;";
  const view = render(<MarkdownView text={open} streaming />);
  expect(screen.getByRole("heading", { name: "说明" })).toBeInTheDocument();
  expect(screen.getByText("const answer = 42;")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "复制代码" })).toBeNull();

  view.rerender(<MarkdownView text={open + "\n~~~\n\n后续正文。"} streaming />);
  expect(screen.getByRole("button", { name: "复制代码" })).toBeInTheDocument();
  expect(screen.getByText("后续正文。")).toBeInTheDocument();
});
it("Markdown 文本更新不重挂已加载的远程图片", () => {
  const text = "![示意图](https://example.com/image.png)";
  const view = render(<MarkdownView text={text} />);
  const image = screen.getByAltText("示意图");
  fireEvent.load(image);
  expect(
    screen.queryByRole("status", { name: "加载中" }),
  ).not.toBeInTheDocument();
  view.rerender(<MarkdownView text={`${text}\n\n追加说明`} />);
  expect(screen.getByAltText("示意图")).toBe(image);
  expect(
    screen.queryByRole("status", { name: "加载中" }),
  ).not.toBeInTheDocument();
});

it("正文不变时，本地链接按当前目录解析并调用最新的打开操作", () => {
  const text = "[入口](./main.ts#L8)";
  const previous = vi.fn();
  const current = vi.fn();
  const { rerender } = render(
    <MarkdownView text={text} fileRoot="D:/old" onOpenFile={previous} />,
  );
  const props = { text, fileRoot: "D:/new", fileBase: "D:/new/src" };
  rerender(<MarkdownView {...props} onOpenFile={current} />);
  const link = screen.getByRole("button", { name: "入口" });
  fireEvent.click(link);
  expect(previous).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledExactlyOnceWith(
    "D:/new/src/main.ts",
    8,
    link,
  );
  rerender(<MarkdownView {...props} />);
  expect(screen.queryByRole("button", { name: "入口" })).toBeNull();
});

it("正文不变时，本地图片预览跟随当前项目及资源服务", () => {
  const text = "![项目图片](./img.png)";
  const next = "https://asset.localhost/new.png";
  const assetUrl = vi.fn(() => next);
  const { rerender } = render(
    <MarkdownView
      text={text}
      fileRoot="D:/old"
      assetUrl={() => "https://asset.localhost/old.png"}
    />,
  );
  rerender(<MarkdownView text={text} fileRoot="D:/new" assetUrl={assetUrl} />);
  expect(assetUrl).toHaveBeenCalledWith("D:/new/img.png");
  fireEvent.load(screen.getByAltText("项目图片"));
  fireEvent.click(screen.getByRole("button", { name: "打开图片预览" }));
  expect(
    document.querySelector("[data-image-preview-viewport] img"),
  ).toHaveAttribute("src", next);
});

it("正文不变时，文件预览使用当前文档的本地图片渲染器", () => {
  const props = { text: "![示例](./img.png)", fileRoot: "D:/repo" };
  const { rerender } = render(
    <MarkdownView {...props} renderLocalImage={() => "旧图"} />,
  );
  const current = vi.fn(() => "新图");
  rerender(<MarkdownView {...props} renderLocalImage={current} />);
  expect(current).toHaveBeenCalledWith("./img.png", "示例");
  expect(screen.getByText("新图")).toBeVisible();
});

it("回复正文不变时，网页链接跟随浏览器的可用性与当前打开操作", () => {
  const text = "[报告](https://example.test/report)";
  const previous = vi.fn(() => Promise.resolve());
  const current = vi.fn(() => Promise.resolve());
  const unavailable = () => false;
  const { rerender } = render(
    <MarkdownView
      text={text}
      onOpenExternal={previous}
      canOpenUrl={unavailable}
    />,
  );
  const link = () => screen.queryByRole("button", { name: "报告" });
  expect(link()).toBeNull();
  rerender(<MarkdownView text={text} onOpenExternal={previous} />);
  expect(link()).toBeVisible();
  rerender(<MarkdownView text={text} onOpenExternal={current} />);
  fireEvent.click(screen.getByRole("button", { name: "报告" }));
  expect(previous).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledExactlyOnceWith(
    "https://example.test/report",
  );
  rerender(
    <MarkdownView
      text={text}
      onOpenExternal={current}
      canOpenUrl={unavailable}
    />,
  );
  expect(link()).toBeNull();
});

it("通过传入的打开操作处理网页链接，并由文档服务解析本地图", () => {
  const openExternal = vi.fn<(url: string) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const assetUrl = vi.fn(() => "https://asset.localhost/project-image.png");
  render(
    <MarkdownView
      text={"[帮助](https://example.test/help)\n\n![项目图片](./img.png)"}
      fileRoot="D:/project"
      onOpenExternal={openExternal}
      assetUrl={assetUrl}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "帮助" }));
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://example.test/help",
  );
  expect(assetUrl).toHaveBeenCalledWith("D:/project/img.png");
  expect(screen.getByAltText("项目图片")).toHaveAttribute(
    "src",
    "https://asset.localhost/project-image.png",
  );
});

it("shows the full path and a thumbnail for verified Markdown and inline image links", async () => {
  const root = "D:/repo";
  const open = vi.fn();
  const verify = vi.fn((_root: string, path: string) =>
    Promise.resolve({ path, kind: "file" as const }),
  );
  const preview = vi.fn(() =>
    Promise.resolve({
      kind: "image" as const,
      mime: "image/gif",
      content: "R0lG",
      bytes: 3,
    }),
  );
  render(
    <>
      <HintTooltip />
      <MarkdownView
        text={"[动图](./icons/a.gif) 和 `icons/b.gif`"}
        replyFiles={{ root, verify, open, preview }}
      />
    </>,
  );
  const markdown = await screen.findByRole("button", { name: "动图" });
  const inline = await screen.findByRole("button", { name: "icons/b.gif" });
  expect(preview).not.toHaveBeenCalled();
  for (const [link, path] of [
    [markdown, root + "/icons/a.gif"],
    [inline, root + "/icons/b.gif"],
  ] as const) {
    fireEvent.pointerOver(link);
    await waitFor(() => {
      const hint = screen.getByRole("tooltip");
      expect(hint).toHaveTextContent(path);
      expect(hint.querySelector("img")?.src).toBe("data:image/gif;base64,R0lG");
    });
    expect(preview).toHaveBeenLastCalledWith(path);
    fireEvent.pointerOut(link);
  }
  fireEvent.click(inline);
  expect(open).toHaveBeenCalledWith(root + "/icons/b.gif", undefined, inline);
});
