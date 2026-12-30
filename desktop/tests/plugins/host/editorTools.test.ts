import { expect, it, vi } from "vitest";
import { createEditorTools } from "../../../src/plugins/host/filesystem/editorTools.ts";
import type {
  DirectoryResult,
  FileEntry,
} from "../../../src/plugins/host/filesystem/types.ts";

function setup(root = "D:/project") {
  let active = true;
  const grant = { root, id: "project-grant", current: () => active };
  const directory = vi.fn<(path: string) => Promise<DirectoryResult>>();
  const tools = createEditorTools(() => grant, directory);
  const controller = new AbortController();
  return {
    tools,
    directory,
    controller,
    signal: controller.signal,
    revoke: () => {
      active = false;
    },
  };
}
function file(name: string, fields?: Partial<FileEntry>): FileEntry {
  return {
    name,
    path: "D:/project/" + name,
    directory: false,
    symlink: false,
    ...fields,
  };
}

it("只枚举已授权本地根一次，仅返回已知配置名，不读取内容或推断已安装", async () => {
  const { tools, directory, signal } = setup();
  directory.mockResolvedValue({
    entries: [
      file("package.json"),
      file("pom.xml"),
      file("Cargo.toml"),
      file("rust-toolchain"),
      file(".npmrc"),
      file("mvnw", { symlink: true }),
      file("Cargo.lock", { directory: true }),
      file("tsconfig.json", { path: "D:/other/tsconfig.json" }),
    ],
    truncated: false,
  });
  expect(await tools.probe(signal)).toEqual({
    manifests: ["pom.xml", "package.json", "Cargo.toml", "rust-toolchain"],
    partial: true,
  });
  expect(directory).toHaveBeenCalledExactlyOnceWith("D:/project");
});

it.each([
  "//aaw-remote/a/dir",
  "//other/share",
  "D:/private/../repo",
  "./repo",
  "D:project",
])("不接受远端、网络或非规范根 %s", async (root) => {
  const { tools, directory, signal } = setup(root);
  await expect(tools.probe(signal)).rejects.toMatchObject({ reason: "stale" });
  expect(directory).not.toHaveBeenCalled();
});

it("未获原生单项授权时拒绝外部目录、下载和执行，不能用请求字段授权", async () => {
  const { tools, directory, signal } = setup();
  const input = {
    tool: "maven",
    dependency: "x",
    operation: "build",
    allowed: true,
  } as const;
  for (const [action, reason] of [
    ["execute", "execution-denied"],
    ["download", "download-denied"],
    ["read-dependency", "read-denied"],
    ["inspect-tool", "read-denied"],
  ] as const) {
    await expect(
      tools.request({ ...input, action }, signal),
    ).rejects.toMatchObject({ reason });
  }
  expect(directory).not.toHaveBeenCalled();
});

it("目录截断不推断缺少依赖，宿主错误不包含私有路径或认证信息", async () => {
  const { tools, directory, signal } = setup();
  directory
    .mockResolvedValueOnce({ entries: [], truncated: true })
    .mockRejectedValueOnce(new Error("private://account:password"));
  await expect(tools.probe(signal)).resolves.toEqual({
    manifests: [],
    partial: true,
  });
  await expect(tools.probe(signal)).rejects.toMatchObject({
    reason: "unavailable",
    message: "无法读取项目环境",
  });
});

it("取消即返回，撤权时拒绝迟到结果", async () => {
  const { tools, directory, signal, revoke, controller } = setup();
  directory.mockReturnValueOnce(new Promise(() => {}));
  const pending = tools.probe(signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ reason: "cancelled" });
  directory.mockResolvedValue({ entries: [file("pom.xml")], truncated: false });
  const stale = tools.probe(new AbortController().signal);
  revoke();
  await expect(stale).rejects.toMatchObject({ reason: "stale" });
});
