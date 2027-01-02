import { createStore } from "zustand";
import { expect, it, vi } from "vitest";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import type { AgentsService } from "../../../src/plugins/agents/service.ts";
import { createSdkProvider } from "../../../src/plugins/codeagentSdk/sessions/provider.ts";
import { DesktopHost } from "../../../src/plugins/host/lifecycle/runtime.ts";
import type { CodeAgentSdkConnection } from "../../../src/plugins/host/service.ts";
import { createMcpManagement } from "../../../src/plugins/mcp/runtime/management.ts";
import {
  activeMcpProject,
  watchForegroundMcp,
} from "../../../src/plugins/mcp/runtime/foreground.ts";
import { createProjectForeground } from "../../../src/plugins/project/conversation/foreground.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import type { McpManagementHost } from "../../../src/contracts/mcp/management.ts";
import { bindForeground } from "../../helpers/foreground.ts";
import {
  bindRuntimeServices,
  closeRealRuntime,
  getSessionMcp,
  openRealWorkspace,
  projectIndexes,
} from "../../helpers/projectCoordinatorFixture.ts";
import { sdkMessagePage } from "../../helpers/sdkMessagePage.ts";

it("V10、V11 经项目和公共运行时恢复前台工具，保存后只核对当前项目，失焦后停止", async () => {
  const path = "d:/mcp-project";
  const sessionId = "sdk-mcp-history";
  const agentKey = JSON.stringify(["codeagent", "stable"]);
  await projectIndexes.claimSessionProject(
    path,
    agentKey,
    sessionId,
    undefined,
    "sdk",
  );
  const host = new DesktopHost();
  const foreground = createProjectForeground();
  bindForeground(foreground);
  const workspace = createStore(() => ({ activePath: path, toolPaths: {} }));
  const project = {
    sessions: { getSessionMcp },
    projects: { workspace },
    conversation: { foreground: foreground.snapshot },
  } as unknown as ProjectService;
  const sync = vi.fn(() => Promise.resolve({ entries: [], revision: "one" }));
  const managedChange = vi.fn(() => Promise.resolve("changed"));
  const mcp = {
    project: { sync, confirm: vi.fn() },
    managedChange,
  } as unknown as McpManagementHost;
  const request = vi.fn<CodeAgentSdkConnection["request"]>((method) => {
    if (method === "session.get")
      return Promise.resolve({ id: sessionId, directory: path });
    if (method === "session.messages") return Promise.resolve(sdkMessagePage());
    if (method === "session.status")
      return Promise.resolve({ [sessionId]: { type: "idle" } });
    if (method === "config.get" || method === "mcp.status")
      return Promise.resolve({});
    if (method === "config.providers")
      return Promise.resolve({ providers: [] });
    return Promise.resolve([]);
  });
  const connection: CodeAgentSdkConnection = {
    request,
    subscribe: () => Promise.resolve(() => Promise.resolve()),
    close: () => Promise.resolve(),
    version: "fixture",
  };
  Object.assign(host, {
    mcp,
    codeagentSdk: { open: () => Promise.resolve(connection) },
  });
  const agents = {
    selectedId: "codeagent",
    configuration: createStore(() => ({
      codeagentRuntime: "sdk",
      activeAgentId: "codeagent",
    })),
    executableConfiguration: () => ({ value: "codeagent" }),
    selectionKey: () => agentKey,
    resolve: () => ({ id: "codeagent", displayName: "CodeAgent" }),
    buildLaunch: () => ({ command: ["codeagent", "acp"] }),
    readArchive: () => Promise.resolve([]),
    readHistoryEvidence: () => Promise.resolve(null),
  } as unknown as AgentsService;
  const runtime = createRuntime();
  runtime.register(createSdkProvider(host, agents));
  bindRuntimeServices(runtime.protocol, agents);
  const stop = watchForegroundMcp(project, agents);
  try {
    expect(await openRealWorkspace(path, { sessionId })).toMatchObject({
      sessionId,
    });
    await vi.waitFor(() =>
      expect(sync).toHaveBeenCalledWith(path, {}, undefined),
    );
    expect(getSessionMcp("d:/other")).toBeUndefined();
    const service = createMcpManagement(
      mcp,
      agents,
      () => ({}),
      undefined,
      (id) => activeMcpProject(project, agents, id),
    );
    const change = { kind: "toggle" as const, name: "demo", enabled: true };
    await service.managedChange("codeagent", null, "before", change);
    expect(managedChange).toHaveBeenCalledWith(
      "codeagent",
      "before",
      change,
      path,
    );
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    const current = getSessionMcp(path)!;
    workspace.setState({ activePath: "d:/other" });
    await Promise.resolve();
    await current.refresh();
    expect(sync).toHaveBeenCalledTimes(2);
    workspace.setState({ activePath: path });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(3));
    expect(request.mock.calls.map(([method]) => method)).not.toContain(
      "session.promptAsync",
    );
  } finally {
    stop();
    await closeRealRuntime();
    await runtime.shutdown();
    foreground.dispose();
    await host.dispose();
  }
});
