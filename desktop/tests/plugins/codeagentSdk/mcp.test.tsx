import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ProjectMcpEntry,
  ProjectMcpHost,
} from "../../../src/contracts/mcp/runtime.ts";
import { SessionMcp } from "../../../src/plugins/codeagentSdk/sessions/mcp.ts";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";
import { sessionDomains } from "../../../src/plugins/agentRuntime/service.ts";
import { ProjectMcpStatus } from "../../../src/plugins/mcp/ui/ProjectMcpStatus.tsx";
import { sdkMessagePage } from "../../helpers/sdkMessagePage.ts";

afterEach(cleanup);

const directory = "D:/fixture";
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function entry(
  name: string,
  overrides: Partial<ProjectMcpEntry> = {},
): ProjectMcpEntry {
  return {
    name,
    ownership: "native",
    configuration: "saved",
    source: "local",
    ...overrides,
  };
}

interface State {
  scope: string;
  status: string;
  error?: string;
}

function fixture(status: Record<string, State>, rows: ProjectMcpEntry[]) {
  const host = {
    sync: vi.fn<ProjectMcpHost["sync"]>((_path, _observed, only) =>
      Promise.resolve({
        entries: rows.filter((item) => !only || item.name === only),
        revision: "one",
      }),
    ),
    confirm: vi.fn<ProjectMcpHost["confirm"]>(() => Promise.resolve()),
  };
  const controls = { loading: true, offline: new Set<string>() };
  const request = vi.fn(
    (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const name = String(params.name);
      if (method === "mcp.status") return Promise.resolve(status);
      if (method === "mcp.connect") {
        if (controls.offline.has(name)) return Promise.resolve(false);
        status[name] = { status: "connected", scope: "local" };
        return Promise.resolve(true);
      }
      if (method === "mcp.disconnect") {
        delete status[name];
        return Promise.resolve(true);
      }
      if (method === "server.reload") {
        if (!controls.loading)
          return Promise.resolve({
            results: { mcp: { success: 0, failed: 1, errors: ["secret"] } },
          });
        for (const item of rows) {
          if (item.pendingReload && item.configuration === "saved")
            status[item.name] = { scope: "local", status: "connected" };
        }
        return Promise.resolve({
          results: { mcp: { success: 1, failed: 0, errors: [] } },
        });
      }
      throw new Error("不允许后台调用工具或操作会话");
    },
  );
  const transport = {
    request,
    subscribe: () => Promise.resolve(() => {}),
    projectMcp: host,
  };
  const refresh = vi.fn();
  const mcp = new SessionMcp(directory, transport, host, refresh);
  const calls = (method: string) =>
    request.mock.calls
      .filter(([key]) => key === method)
      .map(([, params]) => params);
  const start = async () => {
    const release = mcp.activate();
    await vi.waitFor(
      () => expect(mcp.getState().entries).toHaveLength(rows.length),
      { interval: 1 },
    );
    return release;
  };
  return { mcp, transport, host, controls, request, calls, refresh, start };
}

it("V10 自动恢复只连接已启用的失败项，重连与单项重试都复用其他连接", async () => {
  const f = fixture(
    {
      ok: { scope: "local", status: "connected" },
      off: { scope: "local", status: "disabled" },
      wait: { scope: "local", status: "needs_auth" },
      register: { scope: "local", status: "needs_client_registration" },
      broken: {
        scope: "local",
        status: "failed",
        error: "ECONNREFUSED secret",
      },
      recover: { scope: "local", status: "failed" },
      hidden: { scope: "local", status: "failed" },
    },
    ["ok", "off", "wait", "register", "broken", "recover"]
      .map((name) => entry(name))
      .concat([entry("hidden", { configuration: "disabled" })]),
  );
  f.controls.offline.add("broken");
  await f.start();
  expect(f.calls("mcp.connect")).toEqual([
    { directory, name: "broken" },
    { directory, name: "recover" },
  ]);
  expect(f.calls("server.reload")).toEqual([]);
  expect(
    f.mcp.getState().entries.find(({ name }) => name === "broken"),
  ).toMatchObject({
    connection: "failed",
    issue: "服务拒绝连接",
  });
  expect(JSON.stringify(f.mcp.getState())).not.toContain("secret");
  f.mcp.disconnected();
  f.mcp.recovered();
  await vi.waitFor(() => expect(f.calls("mcp.connect")).toHaveLength(3));
  expect(f.calls("mcp.connect").at(-1)).toEqual({ directory, name: "broken" });
  f.controls.offline.clear();
  await f.mcp.refresh("broken");
  expect(f.host.sync).toHaveBeenLastCalledWith(
    directory,
    expect.any(Object),
    "broken",
  );
  expect(f.mcp.getState().entries).toHaveLength(7);
  expect(f.mcp.getState().entries.at(-1)).toMatchObject({
    name: "broken",
    connection: "connected",
  });
  expect(
    f.request.mock.calls.every(([, params]) => params.directory === directory),
  ).toBe(true);
});

it("V11、V12 等效原生项不重复创建，冲突、其他项目、来源不明均不连接", async () => {
  const f = fixture(
    {
      reused: { status: "connected", scope: "user" },
      foreign: { status: "failed", scope: "user" },
      unknown: { status: "failed", scope: "dynamic" },
    },
    [
      entry("reused", { ownership: "reused", source: "user" }),
      entry("foreign", {
        ownership: "conflict",
        issue: "同名不同配置",
        source: "user",
      }),
      entry("unknown", { source: "dynamic" }),
      entry("elsewhere", { ownership: "elsewhere", configuration: "unknown" }),
    ],
  );
  await f.start();
  expect(f.request.mock.calls.map(([method]) => method)).toEqual([
    "mcp.status",
  ]);
  expect(f.host.sync).toHaveBeenCalledWith(
    directory,
    { reused: "user", foreign: "user", unknown: "dynamic" },
    undefined,
  );
  expect(f.host.confirm).not.toHaveBeenCalled();
});

it("V13 已保存但重载失败后保留回执，重试只核对目标并确认生效，停用时断开", async () => {
  const rows = [entry("demo", { ownership: "managed", pendingReload: true })];
  const f = fixture({ demo: { scope: "local", status: "connected" } }, rows);
  f.controls.loading = false;
  await f.start();
  expect(f.calls("mcp.disconnect")).toEqual([{ directory, name: "demo" }]);
  expect(f.calls("server.reload")).toEqual([
    { directory, scope: "project", types: ["mcp"] },
  ]);
  expect(f.host.confirm).not.toHaveBeenCalled();
  expect(f.mcp.getState().entries[0]).toMatchObject({
    pendingReload: true,
    issue: "配置已保存，项目重载失败",
  });
  f.controls.loading = true;
  render(<ProjectMcpStatus runtime={f.mcp} state={f.mcp.getState()} />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "重试 demo" }));
  await vi.waitFor(() =>
    expect(f.host.confirm).toHaveBeenCalledWith(directory, "one", ["demo"]),
  );
  expect(f.calls("mcp.disconnect")).toHaveLength(1);
  expect(f.calls("mcp.connect")).toHaveLength(0);
  expect(f.refresh).toHaveBeenCalledOnce();
  expect(f.mcp.getState().entries[0]).toMatchObject({
    pendingReload: false,
    connection: "connected",
  });
  rows[0] = entry("demo", {
    ownership: "managed",
    pendingReload: true,
    configuration: "disabled",
  });
  await f.mcp.refresh(undefined, "managed");
  expect(f.calls("mcp.disconnect")).toHaveLength(2);
  expect(f.calls("mcp.connect")).toHaveLength(0);
  expect(f.mcp.getState().entries[0]).toMatchObject({
    pendingReload: false,
    configuration: "disabled",
  });
});

it("共享入口只确认实际调用的服务和工具，查询清单不会让整组服务变成可用", async () => {
  const gateway = "plugin:aaw:session";
  const metrics = "plugin:aaw:metrics";
  const issue = "当前服务尚未加载项目插件，等待更新";
  const f = fixture({ [gateway]: { status: "connected", scope: "dynamic" } }, [
    entry(gateway, { source: "dynamic", ownership: "managed" }),
    entry(metrics, { source: "dynamic", ownership: "managed", issue }),
  ]);
  Object.assign(f.transport, { plugins: [gateway] });
  await f.start();
  const observe = (operation: string) =>
    f.mcp.observe({
      type: "tool_call",
      sessionId: "a",
      toolCallId: operation,
      toolName: "mcp__plugin_aaw_session__" + operation,
      rawInput: { server: "metrics", tool: "read", arguments: {} },
      status: "completed",
    });
  observe("list");
  expect(f.mcp.getState().entries.some((e) => e.invocation)).toBe(false);
  observe("call");
  const [common, row] = f.mcp.getState().entries;
  expect(common).toMatchObject({ name: gateway });
  expect(common?.invocation).toBeUndefined();
  expect(row).toMatchObject({
    invocation: "succeeded",
    invokedTool: "read",
    connection: "connected",
  });
  expect(row?.issue).toBeUndefined();
  await f.mcp.refresh();
  expect(f.mcp.getState().entries[1]).toMatchObject({
    name: metrics,
    invocation: "succeeded",
    issue: undefined,
  });
});

it("V14 连接、授权、调用有各自证据，服务检测不会替用户执行业务工具", async () => {
  const f = fixture({ example: { status: "connected", scope: "local" } }, [
    entry("example"),
  ]);
  await f.start();
  const show = () => (
    <ProjectMcpStatus runtime={f.mcp} state={f.mcp.getState()} />
  );
  const page = render(show());
  expect(
    screen.getByText(
      /配置已保存.*已连接，当前会话可用性待核实.*会话权限未确认.*尚无调用证据/,
    ),
  ).toBeInTheDocument();
  f.mcp.workspaceTools(Promise.resolve(["mcp__example__read"]));
  await Promise.resolve();
  page.rerender(show());
  expect(screen.getByText(/工作区可见.*会话权限未确认/)).toBeInTheDocument();
  f.mcp.workspaceTools(Promise.reject(new Error("读取失败")));
  await Promise.resolve();
  page.rerender(show());
  expect(screen.queryByText(/工作区可见/)).toBeNull();
  f.mcp.permission("call", true);
  f.mcp.observe({
    type: "tool_call",
    sessionId: "a",
    toolCallId: "call",
    toolName: "mcp__example__read",
    status: "failed",
  });
  page.rerender(show());
  expect(screen.getByText(/本次已授权.*上次调用失败/)).toBeInTheDocument();
  f.mcp.observe({
    type: "tool_call_update",
    sessionId: "a",
    toolCallId: "second",
    toolName: "mcp__example__read",
    status: "completed",
  });
  page.rerender(show());
  expect(screen.queryByText(/可用性待核实/)).toBeNull();
  expect(screen.getByText(/本会话曾可用.*上次调用成功/)).toBeInTheDocument();
  expect(screen.getByText(/托管服务须按项目启用/)).toBeInTheDocument();
  expect(f.request.mock.calls.map(([method]) => method)).toEqual([
    "mcp.status",
  ]);
});

it("V13 重载后服务尚未列出新项，连接后再次核对真实来源再确认", async () => {
  const rows = [entry("demo", { ownership: "managed", pendingReload: true })];
  const f = fixture({}, rows);
  f.request.mockResolvedValueOnce({}).mockResolvedValueOnce({
    results: { mcp: { success: 1, failed: 0, errors: [] } },
  });
  await f.start();
  expect(f.calls("mcp.connect")).toEqual([{ directory, name: "demo" }]);
  expect(f.host.confirm).toHaveBeenCalledWith(directory, "one", ["demo"]);
  expect(f.mcp.getState().entries[0]).toMatchObject({
    connection: "connected",
  });
});

it("V10 原生配置重载失败后重新核对，损坏的状态不会触发写入", async () => {
  const f = fixture({ read: { scope: "user", status: "connected" } }, [
    entry("read", { source: "user" }),
  ]);
  await f.start();
  f.controls.loading = false;
  await f.mcp.refresh(undefined, "native");
  expect(f.mcp.getState().issue).toContain("项目重载失败");
  f.controls.loading = true;
  await f.mcp.refresh();
  expect(f.calls("server.reload")).toHaveLength(2);
  expect(f.mcp.getState().issue).toBeUndefined();
  f.host.sync.mockClear();
  f.request.mockResolvedValueOnce([{ name: "invalid" }]);
  await f.mcp.refresh();
  expect(f.host.sync).not.toHaveBeenCalled();
  expect(f.mcp.getState().issue).toContain("无法读取项目服务状态");
});

it("V15 预读、候选、已切换与已关闭的租约不能写配置，也不转回本机执行", async () => {
  const f = fixture({}, [entry("service")]);
  const draft = new SdkSession(f.transport);
  f.request.mockImplementation((method) =>
    Promise.resolve(method === "config.providers" ? { providers: [] } : []),
  );
  draft.prepareDraft(directory, () => {});
  expect(f.host.sync).not.toHaveBeenCalled();
  await expect(draft.newSession("//aaw-remote/remote/path")).rejects.toThrow(
    "远程项目",
  );
  await expect(
    draft.newSession(directory, { additionalDirectories: ["D:/other"] }),
  ).rejects.toThrow("工作区目录");
  await expect(
    draft.newSession(directory, {
      mcpServers: [
        { type: "http", name: "browser", url: "https://invalid", headers: [] },
      ],
    }),
  ).rejects.toThrow("隔离会话工具");
  expect(f.calls("session.create")).toEqual([]);
  const pending = deferred();
  f.request.mockReturnValueOnce(pending.promise);
  const port = sessionDomains(draft).tools.mcp!;
  const release = port.activate();
  await vi.waitFor(() => expect(f.calls("mcp.status")).toHaveLength(1));
  release();
  pending.resolve({});
  await draft.closeSession();
  await port.refresh();
  expect(f.host.sync).not.toHaveBeenCalled();
  expect(f.calls("mcp.connect")).toEqual([]);
  const candidate = new SdkSession(f.transport, {}, true);
  candidate.prepareDraft(directory, () => {});
  expect(sessionDomains(candidate).tools.mcp).toBeUndefined();
  await candidate.closeSession();
});

it("V10、V24 服务未响应时会话先就绪，派发不等待 MCP，服务重连后再次核对", async () => {
  const f = fixture({}, []);
  const pending = deferred();
  const replies: Record<string, unknown> = {
    "session.create": { directory, id: "s" },
    "config.get": {},
    "config.providers": { providers: [] },
    "command.list": [],
    "session.messages": sdkMessagePage(),
    "session.status": { s: { type: "idle" } },
    "permission.list": [],
    "question.list": [],
    "session.promptAsync": true,
    "mcp.status": pending.promise,
  };
  f.request.mockImplementation((method) => Promise.resolve(replies[method]));
  const session = new SdkSession(f.transport);
  await session.newSession(directory);
  const port = sessionDomains(session).tools.mcp!;
  const stop = port.activate();
  await vi.waitFor(() => expect(f.calls("mcp.status")).toHaveLength(1));
  const turn = session.prompt("fixture").catch(() => undefined);
  await vi.waitFor(() =>
    expect(f.calls("session.promptAsync")).toHaveLength(1),
  );
  expect(f.host.sync).not.toHaveBeenCalled();
  pending.resolve({});
  await vi.waitFor(() => expect(f.host.sync).toHaveBeenCalledOnce());
  await session.recover();
  await vi.waitFor(() => expect(f.host.sync).toHaveBeenCalledTimes(2));
  stop();
  await session.closeSession();
  await turn;
});

it("冷恢复的临时插件 pending 不算就绪，也不会通过新建会话或发消息激活", async () => {
  const name = "plugin:aaw:metrics";
  const row = entry(name, { source: "dynamic", ownership: "managed" });
  const f = fixture({ [name]: { scope: "dynamic", status: "pending" } }, [row]);
  f.request.mockImplementation((method) => {
    if (method === "mcp.status")
      return Promise.resolve({
        [name]: { scope: "dynamic", status: "pending" },
      });
    if (method === "mcp.connect") return Promise.resolve({ status: "pending" });
    return Promise.reject(new Error(method));
  });
  const mcp = new SessionMcp(
    directory,
    { ...f.transport, plugins: [name] },
    f.host,
    f.refresh,
  );
  const stop = mcp.activate();
  await vi.waitFor(() =>
    expect(mcp.getState().entries[0]?.issue).toContain("等待连接"),
  );
  expect(mcp.getState().entries[0]?.connection).toBe("unknown");
  expect(f.request.mock.calls.map(([m]) => m)).toEqual([
    "mcp.status",
    "mcp.connect",
    "mcp.status",
  ]);
  expect(f.refresh).not.toHaveBeenCalled();
  expect(f.host.confirm).not.toHaveBeenCalled();
  stop();
});

it("动态服务的握手、工作区可见和实际调用分开核实，生成中不替换服务", async () => {
  const name = "plugin:aaw:metrics";
  const f = fixture({ [name]: { scope: "dynamic", status: "connected" } }, [
    entry(name, { source: "dynamic", ownership: "managed" }),
  ]);
  let idle = false;
  const reloadPlugins = vi.fn(() => Promise.reject(new Error("候选未激活")));
  const mcp = new SessionMcp(
    directory,
    { ...f.transport, plugins: [name], reloadPlugins },
    f.host,
    f.refresh,
    () => (idle ? "original" : undefined),
  );
  const stop = mcp.activate();
  await vi.waitFor(() =>
    expect(mcp.getState().entries[0]?.connection).toBe("connected"),
  );
  expect(mcp.getState().entries[0]?.isWorkspaceVisible).toBe(false);
  mcp.workspaceTools(Promise.resolve(["mcp__plugin_aaw_metrics__query"]));
  await vi.waitFor(() =>
    expect(mcp.getState().entries[0]?.isWorkspaceVisible).toBe(true),
  );
  expect(mcp.getState().entries[0]?.invocation).toBeUndefined();
  await mcp.refresh(undefined, "managed");
  expect(reloadPlugins).not.toHaveBeenCalled();
  idle = true;
  mcp.idle();
  await vi.waitFor(() => expect(reloadPlugins).toHaveBeenCalledTimes(1));
  expect(mcp.getState().issue).toContain("待更新");
  expect(f.calls("server.reload")).toEqual([]);
  stop();
});

it("恢复旧会话按租约激活内置 MCP，不依赖管理页或工作区，也不发空消息", async () => {
  const f = fixture({}, []);
  const gateway = "plugin:aaw:session";
  const responses: Record<string, unknown> = {
    "session.get": { directory, id: "restored", workspaceID: "default" },
    "session.status": { restored: { type: "idle" } },
    "session.messages": sdkMessagePage(),
    "permission.list": [],
    "question.list": [],
    "config.get": {},
    "config.providers": { providers: [] },
    "command.list": [],
    "mcp.connect": { status: "connected", scope: "dynamic" },
  };
  f.request.mockImplementation((method) => Promise.resolve(responses[method]));
  const session = new SdkSession({ ...f.transport, plugins: [gateway] });
  try {
    await session.loadSession("restored", directory);
    expect(f.calls("mcp.connect")).toEqual([{ directory, name: gateway }]);
    expect(f.calls("session.create")).toHaveLength(0);
    expect(f.calls("session.promptAsync")).toHaveLength(0);
    const pending = session.prompt("查可用工具").catch(() => {});
    await vi.waitFor(() =>
      expect(f.calls("session.promptAsync")).toHaveLength(1),
    );
    expect(f.calls("session.promptAsync")[0]?.system).toContain(
      "mcp__plugin_aaw_session__list",
    );
    expect(f.calls("session.promptAsync")[0]).toMatchObject({
      sessionID: "restored",
      permission_mode: "default",
      parts: [{ type: "text", text: "查可用工具" }],
    });
    await session.closeSession();
    await pending;
  } finally {
    await session.closeSession();
  }
});
