import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import {
  createTestDocuments,
  documentFileHost,
} from "../../helpers/documents.ts";
import { contextBindings } from "../../../src/plugins/documents/editor/chatContext.ts";
import { FilePreview } from "../../../src/plugins/documents/ui/FilePreview.tsx";
import type { EditorFocus } from "../../../src/contracts/composer/editorContext.ts";
vi.mock("../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));
const project = "D:/root";
const path = project + "/src/A.java";
const text = "前文\n🙂甲乙\n后文";
const frozen: EditorFocus = {
  docId: "doc",
  version: 1,
  path: "src/A.java",
  cursor: { line: 0, column: 0 },
};
function setup(owner = project) {
  const rules = vi.fn().mockResolvedValue([]);
  const documents = createTestDocuments({
    ...documentFileHost,
    editorExclusions: rules,
    editorConfig: undefined,
    preview: () => Promise.resolve({
      kind: "text" as const,
      content: text,
      mime: "text/plain",
      bytes: 23,
    }),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
  });
  const source = documents.editorContext!;
  let closeTab: (project: string, tab: string) => void;
  let enabled = true,
    selected = "file-1",
    refresh: () => void = () => {};
  const binding = contextBindings(source)!;
  const off = binding.controls({
    enabled: () => enabled,
    active: (root, tab) => owner === root && tab === selected,
    subscribe(fn, closed) {
      closeTab = closed;
      refresh = fn;
      return () => {};
    },
  });
  return {
    documents,
    source,
    rules,
    closeTab() {
      closeTab(owner, selected);
    },
    setOwner(project: string) {
      owner = project;
      refresh();
    },
    setTab(tab: string) {
      selected = tab;
      refresh();
    },
    toggle() {
      enabled = !enabled;
      refresh();
    },
    dispose() {
      off();
      documents.dispose();
    },
  };
}

it("切换标签和重新授权沿用原选区身份，重新选择相同代码才更新", async () => {
  const env = setup();
  const { source, documents } = env;
  const token = () => source.selectionToken?.(project, "agent");
  const mount = () => render(
    <FilePreview documents={documents} contextTab="file-1" path={path} project={project} onOpen={() => {}} />,
  );
  let ui = mount();
  try {
    await waitFor(() => expect(source.read(project, "agent")).toBeDefined());
    const first = token();
    expect(first).toBeDefined();
    env.setTab("file-2");
    expect(token()).toBeUndefined();
    env.setTab("file-1");
    await waitFor(() => expect(token()).toBe(first));
    const original = documents.editor.snapshot(path)!.docId;
    ui.unmount();
    expect(documents.editor.snapshot(path)).toBeUndefined();
    ui = mount();
    await waitFor(() => expect(token()).toBe(first));
    expect(documents.editor.snapshot(path)!.docId).not.toBe(original);
    const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "文件源码" }))!;
    act(() => view.focus());
    const select = () => act(() => view.dispatch({ selection: { anchor: 5, head: 7 }, userEvent: "select" }));
    select();
    const selected = token();
    expect(selected).toBeDefined();
    expect(selected).not.toBe(first);
    act(() => view.dispatch({ selection: { anchor: 5, head: 7 } }));
    expect(token()).toBe(selected);
    select();
    expect(token()).not.toBe(selected);
  } finally {
    ui.unmount();
    env.dispose();
  }
});

it("同一文件的嵌套项目、标签独立消费，关闭标签或释放项目后重新选择", async () => {
  const env = setup();
  const { source, documents } = env;
  const child = project + "/src";
  const other = project + "/src/B.java";
  const open = async (root: string, tab = "file-1", file = path) => {
    env.setOwner(root);
    env.setTab(tab);
    const ui = render(
      <FilePreview documents={documents} contextTab={tab} path={file} project={root} onOpen={() => {}} />,
    );
    try {
      await waitFor(() => expect(source.read(root, "agent")).toBeDefined());
      const token = source.selectionToken?.(root, "agent");
      expect(token).toBeDefined();
      return token;
    } finally {
      ui.unmount();
    }
  };
  // 两项目共享同一快照时也不能共享已消费身份。
  const release = documents.editor.retain(path, project);
  try {
    const first = await open(project);
    const second = await open(child);
    expect(second).not.toBe(first);
    expect(await open(project, "file-2")).not.toBe(first);
    expect(await open(project, "file-1", other)).not.toBe(first);
    expect(await open(project)).toBe(first);
    env.closeTab();
    const reopened = await open(project);
    expect(reopened).not.toBe(first);
    documents.releaseProject(project);
    expect(await open(project)).not.toBe(reopened);
    expect(await open(child)).toBe(second);
  } finally {
    release();
    env.dispose();
  }
});

it("publishes only the foreground CM view and verifies the frozen path after the editor closes", async () => {
  const env = setup();
  const { source, documents, rules } = env;
  const read = () => source.read(project, "agent");
  const spy = vi.fn();
  const stop = source.subscribe(spy);
  const { unmount } = render(
    <FilePreview
      documents={documents}
      contextTab="file-1"
      path={path}
      project={project}
      onOpen={() => {}}
    />,
  );
  try {
    const content = await screen.findByRole("textbox", { name: "文件源码" });
    const view = EditorView.findFromDOM(content)!;
    await waitFor(() => expect(read()?.path).toBe("src/A.java"));
    expect(read()?.selection).toBeUndefined();
    expect(source.read("D:/other", "agent")).toBeUndefined();
    act(() => view.dispatch({ selection: { anchor: 7, head: 5 } }));
    expect(read()?.selection).toBeUndefined();
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 7, head: 5 }, userEvent: "select.pointer" });
    });
    const selected = read()!;
    expect(selected).toMatchObject({
      path: "src/A.java",
      cursor: { line: 1, column: 2 },
      selection: {
        from: { line: 1, column: 2 },
        to: { line: 1, column: 4 },
        text: "甲乙",
      },
    });
    expect(read()).toBe(selected);
    expect(JSON.stringify(selected)).not.toContain("前文");
    expect(spy).toHaveBeenCalled();
    act(() => view.dispatch({ changes: { from: 0, insert: "!" } }));
    expect(read()?.version).toBeGreaterThan(selected.version);
    expect(read()?.selection).toBeUndefined();
    expect(rules).toHaveBeenCalledTimes(1);
    env.setTab("file-2");
    expect(read()).toBeUndefined();
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect(read()).toBeUndefined();
    unmount();
    expect(await source.verify!(project, "agent", selected)).toBe(true);
    expect(rules).toHaveBeenLastCalledWith(project, path);
    env.toggle();
    expect(await source.verify!(project, "agent", selected)).toBe(false);
  } finally {
    unmount();
    stop();
    env.dispose();
  }
});
it("checks sensitive ancestors before publishing and again at dispatch", async () => {
  const owner = "D:/home/.KuBe/nested";
  const env = setup(owner);
  const { unmount } = render(
    <FilePreview
      documents={env.documents}
      contextTab="file-1"
      path={owner + "/src/A.java"}
      project={owner}
      onOpen={() => {}}
    />,
  );
  try {
    const content = await screen.findByRole("textbox", { name: "文件源码" });
    const view = EditorView.findFromDOM(content)!;
    act(() => view.dispatch({ selection: { anchor: 7, head: 5 } }));
    expect(env.source.read(owner, "agent")).toBeUndefined();
    for (const [root, name] of [
      [owner, frozen.path],
      ["D:\\home\\.kube", "config"],
      ["/home/.config", "gcloud/config"],
      ["/home/.ssh/nested", "config"],
    ] as const) {
      expect(await env.source.verify!(root, "agent", { ...frozen, path: name })).toBe(false);
    }
    expect(env.rules).not.toHaveBeenCalled();
  } finally {
    unmount();
    env.dispose();
  }
});

it("denies remote, sensitive, escaping and ignored paths, including on retry after grant revocation", async () => {
  const env = setup();
  const { rules, source } = env;
  const verify = (p = frozen.path, root = project) =>
    source.verify!(root, "a", { ...frozen, path: p });
  try {
    for (const name of [
      ".env.local",
      "id_rsa",
      "id_ed25519_sk",
      "src/id_ecdsa_sk.bak",
      ".git-credentials.bak",
      "src/.npmrc.bak",
      "src/.ssh/config",
      "token.json",
      "credentials.yml",
      "secret.key",
      "../A.java",
      "C:/secret",
      "/a",
      "d\\f",
      ".git/config",
    ])
      expect(await verify(name)).toBe(false);
    expect(await verify("A.java", "//aaw-remote/a/home")).toBe(false);
    expect(rules).not.toHaveBeenCalled();
    const git = { file: ".gitignore", directory: "", content: "*.java" };
    const ai = { file: ".aiignore", directory: "src", content: "!A.java" };
    rules.mockResolvedValueOnce([git, ai]);
    expect(await verify()).toBe(false);
    rules.mockResolvedValueOnce([git, { ...ai, file: ".gitignore" }]);
    expect(await verify()).toBe(true);
    rules.mockResolvedValueOnce([
      { ...git, content: "src/" },
      { ...ai, file: ".gitignore" },
    ]);
    expect(await verify()).toBe(false);
    rules.mockResolvedValueOnce([{ ...ai, content: "\uFEFFA.java" }]);
    expect(await verify()).toBe(false);
    for (const file of [".gitignore", ".aiignore"]) {
      rules.mockResolvedValueOnce([
        { ...git, file, content: "*.java\n!a.java" },
      ]);
      expect(await verify()).toBe(false);
      rules.mockResolvedValueOnce([
        { ...git, file, content: "*.JAVA\n!b.java" },
      ]);
      expect(await verify()).toBe(false);
    }
    rules.mockRejectedValueOnce(new Error("已撤权"));
    expect(await verify()).toBe(false);
  } finally {
    env.dispose();
  }
});
it("授权晚于切回输入框时，不补挂选区或重放搜索定位", async () => {
  const env = setup();
  let allow!: (value: unknown[]) => void;
  env.rules.mockReturnValueOnce(new Promise((resolve) => { allow = resolve; }));
  const ui = render(
    <>
      <FilePreview documents={env.documents} contextTab="file-1" path={path}
        project={project} onOpen={() => {}} />
      <textarea aria-label="消息输入框" />
    </>,
  );
  try {
    const read = () => env.source.read(project, "agent");
    const view = EditorView.findFromDOM(
      await screen.findByRole("textbox", { name: "文件源码" }),
    )!;
    await waitFor(() => expect(env.rules).toHaveBeenCalled());
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 5, head: 7 }, userEvent: "select.pointer" });
      screen.getByLabelText("消息输入框").focus();
    });
    await act(async () => { allow([]); await Promise.resolve(); });
    await waitFor(() => expect(read()?.path).toBe(frozen.path));
    expect(read()?.selection).toBeUndefined();
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 0, head: 2 }, userEvent: "select.search" });
    });
    expect(read()?.selection).toBeUndefined();
    act(() => view.dispatch({ selection: { anchor: 0, head: 2 }, userEvent: "select" }));
    expect(read()?.selection?.text).toBe("前文");
  } finally {
    ui.unmount();
    env.dispose();
  }
});
it("drops late authorizations after a tab change", async () => {
  const env = setup();
  let resolve!: (value: unknown[]) => void;
  env.rules.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { unmount } = render(
    <FilePreview
      documents={env.documents}
      contextTab="file-1"
      path={path}
      project={project}
      onOpen={() => {}}
    />,
  );
  try {
    await waitFor(() => expect(env.rules).toHaveBeenCalled());
    env.setTab("file-2");
    await act(() => { resolve([]); return Promise.resolve(); });
    expect(env.source.read(project, "a")).toBeUndefined();
  } finally {
    unmount();
    env.dispose();
  }
});

it("普通路径选中密钥正文也不自动附带，冻结引用派发时复查标记", async () => {
  const env = setup();
  const { unmount } = render(
    <FilePreview
      documents={env.documents}
      contextTab="file-1"
      path={path}
      project={project}
      onOpen={() => {}}
    />,
  );
  try {
    const view = EditorView.findFromDOM(
      await screen.findByRole("textbox", { name: "文件源码" }),
    )!;
    const read = () => env.source.read(project, "agent");
    await waitFor(() => expect(read()?.path).toBe(frozen.path));
    const header = "-----BEGIN OPENSSH PRIVATE KEY-----\n";
    act(() =>
      view.dispatch({
        changes: { from: 0, insert: header },
        selection: { anchor: header.length, head: header.length + 2 },
      }),
    );
    expect(read()).toBeUndefined();
    act(() => view.dispatch({ changes: { from: 0, to: header.length } }));
    expect(read()?.selection).toBeUndefined();
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 0, head: 2 }, userEvent: "select" });
    });
    expect(read()?.selection?.text).toBe("前文");
    for (const marker of [
      "-----BEGIN PRIVATE KEY-----",
      "-----END RSA PRIVATE KEY-----",
      "-----BEGIN PGP PRIVATE KEY BLOCK-----",
      "PuTTY-User-Key-File-3:",
    ]) {
      expect(
        await env.source.verify!(project, "agent", {
          ...frozen,
          selection: {
            from: frozen.cursor,
            to: { line: 0, column: marker.length },
            text: marker,
          },
        }),
      ).toBe(false);
    }
  } finally {
    unmount();
    env.dispose();
  }
});

it("查找命中与恢复的选区仅在用户主动触发引用后生效，撤权保持阻断", async () => {
  const env = setup();
  const { source, documents } = env;
  const ui = render(
    <FilePreview documents={documents} contextTab="file-1" path={path} project={project} onOpen={() => {}} />,
  );
  const receive = vi.fn(() => !!source.read(project, "agent")?.selection);
  const stop = source.onQuote!(receive);
  try {
    await waitFor(() => expect(source.read(project, "agent")).toBeDefined());
    const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "文件源码" }))!;
    const quote = async () => {
      fireEvent.contextMenu(view.contentDOM);
      const entry = await screen.findByRole("menuitem", { name: /引用到聊天/ });
      expect(entry).not.toHaveTextContent("Ctrl+Enter");
      fireEvent.click(entry);
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 5, head: 7 }, userEvent: "select.search" });
    });
    expect(receive).not.toHaveBeenCalled();
    expect(source.read(project, "agent")?.selection).toBeUndefined();
    await quote();
    expect(receive).toHaveBeenCalledTimes(1);
    expect(source.read(project, "agent")?.selection?.text).toBe("甲乙");
    act(() => view.dispatch({ selection: { anchor: 0, head: 2 } }));
    expect(receive).toHaveBeenCalledTimes(1);
    await quote();
    expect(receive).toHaveBeenCalledTimes(2);
    expect(source.read(project, "agent")?.selection?.text).toBe("前文");
    env.toggle();
    await quote();
    expect(receive).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    ui.unmount();
    env.dispose();
  }
});
