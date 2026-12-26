import { expect, it, vi } from "vitest";
import { createEditorTools } from "../../../src/plugins/host/filesystem/editorTools.ts";
import type {
  DirectoryResult,
  FileEntry,
} from "../../../src/plugins/host/filesystem/types.ts";

function entry(path: string, override: Partial<FileEntry> = {}): FileEntry {
  return {
    name: path.split("/").at(-1)!,
    directory: false,
    symlink: false,
    path,
    ...override,
  };
}

function fixture(selected: string | null = "D:/tools") {
  const grant = { root: "D:/workspace", id: "worktree", current: () => true };
  let active = grant;
  const picker = {
    pickDirectory: vi.fn(() => Promise.resolve(selected)),
    stat: vi.fn((path: string) =>
      Promise.resolve(entry(path, { directory: true })),
    ),
  };
  const read = vi.fn<(path: string) => Promise<DirectoryResult>>();
  const controller = new AbortController();
  const host = createEditorTools(() => active, read, picker);
  return {
    host,
    read,
    picker,
    controller,
    signal: controller.signal,
    move: () => {
      active = { ...grant, id: "next" };
    },
  };
}

it.each([
  ["maven", "mvn.cmd"],
  ["rustfmt", "rustfmt.exe"],
  ["node", "node.exe"],
  ["cargo", "cargo.exe"],
  ["prettier", "prettier.cmd"],
] as const)(
  "显式选择目录只识别 %s 入口，不授予执行或下载",
  async (tool, name) => {
    const { host, read, picker, signal } = fixture();
    const path = "D:/tools/" + name;
    read.mockResolvedValue({
      entries: [entry(path), entry("D:/tools/settings.xml")],
      truncated: false,
    });
    await expect(host.chooseInstallation(tool, signal)).resolves.toEqual({
      tool,
      entry: path,
      status: "candidate",
    });
    expect(picker.stat).toHaveBeenCalledExactlyOnceWith("D:/tools");
    expect(read).toHaveBeenCalledExactlyOnceWith("D:/tools");
    await expect(
      host.request({ action: "execute", tool, operation: "format" }, signal),
    ).rejects.toMatchObject({ reason: "execution-denied" });
    await expect(
      host.request(
        { action: "download", tool: "maven", dependency: "x" },
        signal,
      ),
    ).rejects.toMatchObject({ reason: "download-denied" });
  },
);

it("JDK 需要同一目录下 java 与 javac，最多下降一层 bin", async () => {
  const { host, read, signal } = fixture("/opt/java");
  read
    .mockResolvedValueOnce({
      entries: [entry("/opt/java/bin", { directory: true })],
      truncated: false,
    })
    .mockResolvedValueOnce({
      entries: [entry("/opt/java/bin/java"), entry("/opt/java/bin/javac")],
      truncated: false,
    });
  await expect(host.chooseInstallation("jdk", signal)).resolves.toEqual({
    tool: "jdk",
    status: "candidate",
    entry: "/opt/java/bin/javac",
  });
  expect(read.mock.calls).toEqual([["/opt/java"], ["/opt/java/bin"]]);
  read.mockResolvedValueOnce({
    entries: [entry("/opt/java/java")],
    truncated: false,
  });
  await expect(host.chooseInstallation("jdk", signal)).resolves.toMatchObject({
    status: "incomplete",
  });
});

it("目录截断、缺失入口、非法链接或歧义给出不同结果", async () => {
  for (const [entries, truncated, status] of [
    [[], true, "incomplete"],
    [[], false, "missing"],
    [
      [entry("D:/tools/bin", { directory: true, symlink: true })],
      false,
      "unsafe",
    ],
    [[entry("D:/tools/node.exe", { symlink: true })], false, "unsafe"],
    [[entry("D:/outside/node.exe")], false, "unsafe"],
    [[entry("D:/tools/node.exe"), entry("D:/tools/NODE.EXE")], false, "unsafe"],
  ] as const) {
    const { host, read, signal } = fixture();
    read.mockResolvedValueOnce({ entries: [...entries], truncated });
    await expect(
      host.chooseInstallation("node", signal),
    ).resolves.toMatchObject({ status });
    expect(read).toHaveBeenCalledOnce();
  }
});

it("未选目录、远端、UNC、别名或非规范目录不会被枚举", async () => {
  for (const path of [
    null,
    "//aaw-remote/host/path",
    "//server/share",
    "D:/tools/../other",
    "D:/bin:stream",
    "D:/tools/NUL.txt",
    "D:/tools/COM1",
  ]) {
    const { host, read, picker, signal } = fixture(path);
    const result = await host.chooseInstallation("jdk", signal);
    expect(result?.status ?? null).toEqual(path === null ? null : "unsafe");
    expect(read).not.toHaveBeenCalled();
    expect(picker.stat).not.toHaveBeenCalled();
  }
  const { host, read, picker, signal } = fixture("D:/redirect");
  picker.stat.mockResolvedValueOnce(entry("E:/other", { directory: true }));
  await expect(host.chooseInstallation("cargo", signal)).resolves.toMatchObject(
    { status: "unsafe" },
  );
  expect(read).not.toHaveBeenCalled();
});

it("选择中项目切换、撤销与取消不触发后续目录读取", async () => {
  const { host, read, picker, controller, signal, move } = fixture();
  const pending = host.chooseInstallation("node", signal);
  move();
  await expect(pending).rejects.toMatchObject({ reason: "stale" });
  picker.pickDirectory.mockReturnValueOnce(new Promise(() => {}));
  const cancelled = host.chooseInstallation("node", signal);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ reason: "cancelled" });
  expect(read).not.toHaveBeenCalled();
  expect(picker.stat).not.toHaveBeenCalled();
});
