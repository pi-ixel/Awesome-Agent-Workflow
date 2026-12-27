import { expect, it, vi } from "vitest";
import { navigationForGrant } from "../../../src/plugins/host/filesystem/codeNavigation.ts";
import { nativeEditorTools } from "../../../src/plugins/host/filesystem/nativeEditorTools.ts";

function setup() {
  const invoke = vi.fn();
  let token = "first";
  const grant = navigationForGrant(
    "D:/project",
    token,
    () => token === "first",
    invoke,
  );
  const scope = {
    getSnapshot: () => (token === "first" ? grant : undefined),
    subscribe: () => () => {},
  };
  const tools = nativeEditorTools(scope, invoke, () => false);
  const controller = new AbortController();
  return {
    tools,
    invoke,
    controller,
    signal: controller.signal,
    revoke: () => {
      token = "next";
    },
  };
}

const entry = (path: string, directory = false) => ({
  path,
  name: path.split("/").at(-1)!,
  directory,
  symlink: false,
});

it("自动探测只提交授权身份，按白名单返回元数据与工具来源", async () => {
  const { tools, invoke, signal } = setup();
  invoke.mockResolvedValue([
    {
      folder: entry("D:/project", true),
      entries: [entry("D:/project/pom.xml"), entry("D:/project/.npmrc")],
      detected: { jdk: "JAVA_HOME" },
      truncated: false,
    },
  ]);
  await expect(tools.probe(signal)).resolves.toEqual({
    manifests: ["pom.xml"],
    detected: { jdk: "JAVA_HOME" },
    partial: false,
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("code_navigation", {
    input: {
      op: "environment",
      root: "D:/project",
      session: "first",
      request: { action: "probe" },
    },
  });
});

it("一次原生选择只核对该次返回的安装入口，所有执行动作仍被拒绝", async () => {
  const { tools, invoke, signal } = setup();
  invoke.mockResolvedValue([
    {
      folder: entry("D:/jdk", true),
      entries: [entry("D:/jdk/bin", true)],
      truncated: false,
    },
    {
      folder: entry("D:/jdk/bin", true),
      entries: [entry("D:/jdk/bin/java.exe"), entry("D:/jdk/bin/javac.exe")],
      truncated: false,
    },
  ]);
  await expect(tools.chooseInstallation("jdk", signal)).resolves.toEqual({
    tool: "jdk",
    status: "candidate",
    entry: "D:/jdk/bin/javac.exe",
  });
  invoke.mockResolvedValue([]);
  expect(await tools.chooseInstallation("jdk", signal)).toBeNull();
  await expect(
    tools.request(
      { action: "execute", tool: "jdk", operation: "build" },
      signal,
    ),
  ).rejects.toMatchObject({ reason: "execution-denied" });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledWith("code_navigation", {
    input: {
      op: "environment",
      root: "D:/project",
      session: "first",
      request: { action: "inspect-tool", tool: "jdk" },
    },
  });
});

it("撤权或取消后不展示迟到的元数据，宿主明文错误不外泄", async () => {
  const { tools, invoke, signal, revoke, controller } = setup();
  invoke.mockRejectedValueOnce(new Error("secret=value"));
  await expect(tools.probe(signal)).rejects.toThrow("无法读取项目环境");
  invoke.mockReturnValueOnce(new Promise(() => {}));
  const pending = tools.probe(signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ reason: "cancelled" });
  invoke.mockResolvedValue([]);
  const late = tools.chooseInstallation("maven", new AbortController().signal);
  revoke();
  expect(tools.getSnapshot()).toBeUndefined();
  await expect(late).rejects.toMatchObject({ reason: "stale" });
});

it.each([
  ["maven", "com.example:demo:1.0.2", "jar"],
  ["cargo", "demo_crate@1.2.3-beta.1", "crate"],
  ["node", "@example/pkg", "package.json"],
  ["node", "demo", "package.json"],
] as const)(
  "每次核对 %s 都需重新选择目录，仅提交精确坐标",
  async (tool, dependency, file) => {
    const { tools, invoke, signal } = setup();
    const request = { action: "read-dependency", tool, dependency } as const;
    invoke
      .mockResolvedValueOnce({ found: [file], incomplete: false })
      .mockResolvedValueOnce(null);
    await expect(tools.request(request, signal)).resolves.toEqual({
      found: [file],
      incomplete: false,
    });
    await expect(tools.request(request, signal)).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledWith("code_navigation", {
      input: {
        op: "environment",
        root: "D:/project",
        session: "first",
        request,
      },
    });
  },
);

it.each([
  ["maven", "com.example:/path:1"],
  ["maven", "com..demo:name:2"],
  ["node", "https://user:password@example.com/app"],
  ["node", "@scope/name/file"],
  ["node", "../outside"],
  ["node", "app && command"],
  ["node", "con.txt"],
  ["cargo", "demo@latest"],
  ["cargo", "demo@1.2.3;execute"],
] as const)("拒绝非法 %s 坐标，不调用原生入口", async (tool, dependency) => {
  const { tools, invoke, signal } = setup();
  await expect(
    tools.request({ action: "read-dependency", tool, dependency }, signal),
  ).rejects.toMatchObject({ reason: "read-denied" });
  expect(invoke).not.toHaveBeenCalled();
});

it("拒绝附带路径或执行授权的请求，核对期间切换项目会丢弃结果", async () => {
  const { tools, invoke, signal, revoke } = setup();
  const input = {
    action: "read-dependency",
    tool: "node",
    dependency: "pkg",
  } as const;
  const injected = { ...input, path: "D:/cache", allow: true };
  await expect(tools.request(injected, signal)).rejects.toMatchObject({
    reason: "read-denied",
  });
  expect(invoke).not.toHaveBeenCalled();
  invoke.mockImplementationOnce(() => {
    revoke();
    return Promise.resolve({ found: ["package.json"], incomplete: false });
  });
  await expect(tools.request(input, signal)).rejects.toMatchObject({
    reason: "stale",
  });
});
