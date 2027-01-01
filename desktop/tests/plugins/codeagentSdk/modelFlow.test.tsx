import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../helpers/workbenchOwner.ts";
import { mutableProjectForeground } from "../../helpers/foreground.ts";
import { createTestProjectWorkbench } from "../../helpers/projectWorkbench.tsx";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import sample from "../../fixtures/codeagent-1.2616.01.json";
import {
  ContextRing,
  ModelTag,
} from "../../../src/plugins/project/conversation/ui/InputStatusBar.tsx";
import { SessionInventory } from "../../../src/shared/ui/SessionInventory.tsx";
import { projectOverlay } from "../../../src/plugins/project/ui/workbenchViews.tsx";

const modelID = "deepseek-v4.1-flash-1017";
const workspacePath = "D:/project-sdk";
afterEach(() => {
  cleanup();
  localStorage.clear();
});

async function fixture(
  draft = false,
  configured = modelID,
  catalog: unknown = sample.catalog,
) {
  const { request, runtime, emitSdk } = startSdkRuntime("sdk");
  const original = request.getMockImplementation()!;
  const settings = { catalog: "ok", failure: "", model: configured };
  request.mockImplementation(async (method, p) => {
    if (method === "config.get") return { model: settings.model };
    if (method === "config.providers") {
      if (settings.catalog === "failed") throw new Error("timeout");
      return settings.catalog === "empty" ? { providers: [] } : catalog;
    }
    if (method === "session.create")
      return { id: "sdk-1", directory: p.directory, workspaceID: "ws" };
    if (method === "workspaces.tools" || method === "workspaces.skills")
      return sample.workspacePageExample;
    if (method === "session.promptAsync" && settings.failure) {
      if (settings.failure === "http")
        throw new Error("SDK_REJECTED CodeAgent HTTP 403");
      emitSdk("session.error", {
        sessionID: p.sessionID,
        error: { name: "ProviderModelNotFoundError" },
      });
      return;
    }
    return original(method, p);
  });
  const { project } = await runtime.ready;
  project.projects.registerProject(workspacePath);
  // 使用新建会话按钮的参数，不能用强制草稿开关绕过运行时的决策。
  const opened = await project.sessions.openSession(workspacePath, {
    createFromDraft: draft,
    forceNew: true,
  });
  if (draft) expect(opened).toMatchObject({ sessionId: null, draft: true });
  const state = () => mutableProjectForeground(project).session.getState();
  const workbench = createTestProjectWorkbench(project);
  const sent = () =>
    request.mock.calls
      .filter(([method]) => method === "session.promptAsync")
      .map(([, p]) => p);
  const refresh = () =>
    project.conversation.refreshModels({
      workspacePath,
      sessionId: state().activeSessionId!,
      agentKey: state().agentKey!,
    });
  return {
    settings,
    request,
    project,
    state,
    Wrapper: workbench.Wrapper,
    sent,
    refresh,
    emitSdk,
    async close() {
      cleanup();
      workbench.dispose();
      await runtime.shutdown();
    },
  };
}

it("V01/V22 输入框直接展示项目模型和完整标识，草稿首次派发和清单查看经过公共会话入口", async () => {
  const f = await fixture(true);
  try {
    const { Wrapper } = f;
    const ui = render(<ModelTag />, { wrapper: Wrapper });
    await vi.waitFor(() =>
      expect(
        ui.container.querySelector("[data-hint]")?.getAttribute("data-hint"),
      ).toContain("w3/" + modelID),
    );
    expect(ui.container.textContent).toContain("DeepSeek");
    expect(f.request.mock.calls.some(([k]) => k === "session.create")).toBe(
      false,
    );
    await act(async () => {
      expect(f.state().sendPrompt("首次发送")).toBe(true);
      await vi.waitFor(() => expect(f.sent()).toHaveLength(1), { interval: 1 });
    });
    expect(f.sent()[0]!.model).toEqual({ providerID: "w3", modelID });
    expect(
      f.request.mock.calls.filter(([k]) => k === "config.providers"),
    ).toHaveLength(1);
    for (const kind of ["tools", "skills"] as const) {
      ui.rerender(
        <SessionInventory
          key={kind}
          kind={kind}
          sessionId="sdk-1"
          read={f.project.sessions.readSessionCatalog!}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: kind === "tools" ? "会话工具" : "会话技能",
        }),
      );
      expect(await screen.findByText("demo")).toBeVisible();
      expect(screen.getByText(/工作区清单/)).toBeVisible();
    }
  } finally {
    await f.close();
  }
});

it("V25 #740 两轮双 ID 增量与全文快照进信息流，每轮均只显示一份，思考过程实时可见", async () => {
  const f = await fixture();
  try {
    const original = f.request.getMockImplementation()!;
    const emit = (type: string, data: Record<string, unknown>) =>
      f.emitSdk(type, { sessionID: "sdk-1", ...data });
    const visible = (kind: "assistant" | "thought") => {
      f.state().flushStreamingChunks();
      return f
        .state()
        .items.flatMap((item) => (item.kind === kind ? [item.text] : []));
    };
    f.request.mockImplementation(async (method, p) => {
      if (method !== "session.promptAsync") return original(method, p);
      emit("session.status", { status: { type: "busy" } });
    });
    for (const round of [1, 2]) {
      expect(f.state().sendPrompt("提问" + round)).toBe(true);
      await vi.waitFor(() => expect(f.sent()).toHaveLength(round));
      const messageID = "answer-" + round;
      for (const { id, type, field, partID, chunks } of sample.streamBlocks) {
        const part = { id, messageID, type };
        emit("message.part.updated", { part: { ...part, text: "" } });
        for (const delta of chunks)
          emit("message.part.delta", { messageID, partID, delta, field });
        const before = visible(type === "text" ? "assistant" : "thought");
        emit("message.part.updated", {
          part: { ...part, text: chunks.join("") },
        });
        expect(visible(type === "text" ? "assistant" : "thought")).toEqual(
          Array(round).fill(chunks.join("")),
        );
        expect(before).toEqual(Array(round).fill(chunks.join("")));
      }
      emit("session.status", { status: { type: "idle" } });
      await vi.waitFor(() => expect(f.state().isAgentRunning).toBe(false));
    }
  } finally {
    await f.close();
  }
});

it.each(["http", "event"])(
  "V05 (%s) 服务拒绝已选模型时保留草稿及图片，暂停派发并提示重选",
  async (failure) => {
    const f = await fixture();
    try {
      f.settings.failure = failure;
      const attachments = [
        { type: "image" as const, mimeType: "image/png", data: "YWJj" },
      ];
      expect(f.state().sendPrompt("保留这段消息", attachments)).toBe(true);
      await vi.waitFor(() => expect(f.state().isAgentRunning).toBe(false));
      expect(f.sent()).toHaveLength(1);
      expect(f.state().queuedPrompts).toMatchObject([
        { text: "保留这段消息", attachments, waitsForModel: true },
      ]);
      expect(f.state().queuePaused).toBe(true);
      expect(f.state().modelSelectionError).toContain("重新选择");
    } finally {
      await f.close();
    }
  },
);

it("V04/V05 已手选的完整标识在刷新失败后仍能随下一条消息派发", async () => {
  const f = await fixture(false, "");
  try {
    expect(f.state().currentModelId).toBeNull();
    f.state().switchModel("w3/" + modelID);
    expect(f.state().pendingModelId).toBe("w3/" + modelID);
    f.settings.catalog = "failed";
    await expect(f.refresh()).rejects.toThrow("timeout");
    expect(f.state().sendPrompt("继续使用选择")).toBe(true);
    await vi.waitFor(() => expect(f.sent()).toHaveLength(1));
    expect(f.sent()[0]!.model).toEqual({ providerID: "w3", modelID });
  } finally {
    await f.close();
  }
});

it("V05 读取失败仍可带原模型发送，清单真实为空时展示空状态", async () => {
  const f = await fixture();
  try {
    f.settings.catalog = "failed";
    await expect(f.refresh()).rejects.toThrow("timeout");
    expect(f.state().modelCatalogState).toBe("failed");
    expect(f.state().sendPrompt("test")).toBe(true);
    await vi.waitFor(() => expect(f.sent()).toHaveLength(1));
    expect(f.sent()[0]!.model).toEqual({ providerID: "w3", modelID });
    f.settings.catalog = "empty";
    await f.refresh();
    expect(f.state().modelCatalogState).toBe("ready");
    expect(f.state().refreshedModels).toEqual([]);
  } finally {
    await f.close();
  }
});

it("新会话无明确配置先显示选择模型，手选发送后同项目下次沿用", async () => {
  const f = await fixture(true, "");
  try {
    const ui = render(<ModelTag />, { wrapper: f.Wrapper });
    await vi.waitFor(() =>
      expect(f.state().availableModels.length).toBeGreaterThan(0),
    );
    expect(ui.container).toHaveTextContent("选择模型");
    expect(ui.container).not.toHaveTextContent("服务默认");
    await act(async () => {
      f.state().switchModel("w3/" + modelID);
      expect(f.state().sendPrompt("使用此模型")).toBe(true);
      await vi.waitFor(() => expect(f.sent()).toHaveLength(1));
      await vi.waitFor(() => expect(f.state().isAgentRunning).toBe(false));
      await f.project.sessions.openSession(workspacePath, {
        createFromDraft: true,
        forceNew: true,
      });
    });
    await vi.waitFor(() =>
      expect(f.state().currentModelId).toBe("w3/" + modelID),
    );
    expect(ui.container).toHaveTextContent("DeepSeek");
  } finally {
    await f.close();
  }
});

it("共享 SDK 的内置 HTTP 工具只随新会话租约下发，绑定真实 ID，关闭释放", async () => {
  const { runtime, open } = startSdkRuntime("sdk", true);
  const bound = vi.fn();
  const release = vi.fn(async () => {});
  const server = {
    name: "aaw-visual",
    type: "http",
    url: "http://127.0.0.1:4011/mcp",
    headers: [{ name: "Authorization", value: "Bearer temporary" }],
  } as const;
  try {
    const { project } = await runtime.ready;
    project.projects.registerProject(workspacePath);
    project.sessions.registerSessionTools((context) => {
      const caps = context.agent?.agentCapabilities.mcpCapabilities;
      if (!(caps as { http?: boolean })?.http) return [];
      context.onEstablished?.(bound);
      context.onDispose?.(release);
      return [{ ...server, headers: [...server.headers] }];
    });
    await project.sessions.openSession(workspacePath, { forceNew: true });
    expect(open.mock.calls.filter((call) => call.length > 1)).toEqual([
      [
        expect.any(String),
        expect.objectContaining({
          servers: [server],
          operation: "session.create",
        }),
      ],
    ]);
    expect(bound).toHaveBeenCalledWith("sdk-1");
  } finally {
    await runtime.shutdown();
  }
  expect(release).toHaveBeenCalledTimes(1);
});

it("新草稿显示上次确认的模型，首次发送使用该模型", async () => {
  const f = await fixture(false, modelID, {
    providers: [{ id: "w3", models: {
      [modelID]: { max_context_tokens: 128000 },
      smaller: { max_context_tokens: 16000 },
    } }],
  });
  try {
    f.state().switchModel("w3/smaller");
    expect(f.state().sendPrompt("选择模型")).toBe(true);
    await vi.waitFor(() => expect(f.sent()).toHaveLength(1));
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (method, params) =>
      method === "session.create"
        ? { id: "sdk-2", directory: params.directory, workspaceID: "ws" }
        : original(method, params),
    );
    await f.project.sessions.openSession(workspacePath, {
      createFromDraft: true,
      forceNew: true,
    });
    await vi.waitFor(() =>
      expect(f.state().pendingModelId).toBe("w3/smaller"),
    );
    expect(f.state().activeSessionId).toBeNull();
    expect(f.state().sendPrompt("新会话")).toBe(true);
    await vi.waitFor(() => expect(f.sent()).toHaveLength(2));
    expect(f.sent()[1]).toMatchObject({
      sessionID: "sdk-2",
      model: { providerID: "w3", modelID: "smaller" },
    });
  } finally {
    await f.close();
  }
});

it("草稿的上下文圆环显示已选模型的真实容量，切换后不用旧模型上限", async () => {
  const f = await fixture(true, modelID, {
    providers: [
      {
        id: "w3",
        models: {
          [modelID]: { max_context_tokens: 128000 },
          smaller: { max_context_tokens: 16000 },
        },
      },
    ],
  });
  try {
    await vi.waitFor(() =>
      expect(f.state().currentModelId).toBe("w3/" + modelID),
    );
    const ui = render(<ContextRing />, { wrapper: f.Wrapper });
    fireEvent.mouseEnter(ui.getByRole("button", { name: /上下文用量/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("128k");
    act(() => {
      f.state().switchModel("w3/smaller");
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("16k");
  } finally {
    await f.close();
  }
});

it("SDK Bash 在事件中用命令标明目标，空 patterns 也只放行本次", async () => {
  const f = await fixture();
  try {
    f.project.preferences.setApprovalMode("auto-allow");
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (method, params) =>
      method === "permission.reply" ? true : original(method, params),
    );
    f.emitSdk("permission.asked", {
      sessionID: "sdk-1",
      id: "perm_bash",
      permission: "Bash",
      patterns: [],
      permissionSuggestions: [{ type: "addRules", rules: [] }],
      metadata: { command: "powershell -Command Get-Location" },
    });
    await vi.waitFor(() =>
      expect(
        f.request.mock.calls.filter(([op]) => op === "permission.reply"),
      ).toEqual([
        [
          "permission.reply",
          { directory: workspacePath, requestID: "perm_bash", reply: "once" },
        ],
      ]),
    );
    expect(
      f.project.conversation.foreground.approval.getState().pending,
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

it("SDK Bash 在手动审批时完整预览多行命令，保留标题和原始空白", async () => {
  const f = await fixture();
  try {
    f.project.preferences.setApprovalMode("ask");
    const command =
      'powershell -Command "Write-Output  ' +
      "x".repeat(150) +
      '\nGet-Location"';
    f.emitSdk("permission.asked", {
      sessionID: "sdk-1",
      id: "perm_manual",
      permission: "Bash",
      title: "检查工作目录",
      patterns: [],
      metadata: { command },
    });
    render(<projectOverlay.View />, { wrapper: f.Wrapper });
    const dialog = await screen.findByRole("dialog", { name: "权限审批" });
    expect(dialog).toHaveTextContent("检查工作目录");
    expect(dialog).toHaveTextContent("将执行的命令");
    expect(dialog.querySelector("pre")?.textContent).toBe(command);
  } finally {
    await f.close();
  }
});

it("SDK 真实审批入口按请求 ID 放行一次，缺少可选工具调用 ID 不反复询问", async () => {
  const f = await fixture();
  try {
    f.project.preferences.setApprovalMode("auto-allow");
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (method, params) =>
      method === "permission.reply" ? true : original(method, params),
    );
    const request = {
      sessionID: "sdk-1",
      id: "per_1",
      permission: "read",
      patterns: ["fixture.txt"],
      metadata: {},
      always: [],
    };
    const replies = () =>
      f.request.mock.calls
        .filter(([op]) => op === "permission.reply")
        .map(([, params]) => params);
    f.emitSdk("permission.asked", { ...request, sessionID: "sdk-2" });
    f.emitSdk("permission.asked", request);
    f.emitSdk("permission.updated", request);
    await vi.waitFor(() =>
      expect(replies()).toEqual([
        { directory: workspacePath, requestID: "per_1", reply: "once" },
      ]),
    );
    f.emitSdk("permission.asked", {
      ...request,
      id: "per_2",
      permission: "Bash",
      patterns: ["pwd"],
    });
    await vi.waitFor(() => expect(replies()).toHaveLength(2));
    f.emitSdk("permission.asked", {
      ...request,
      id: "per_3",
      permission: "unknown",
    });
    f.project.preferences.setApprovalMode("ask");
    f.emitSdk("permission.asked", { ...request, id: "per_4" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(replies().map((p) => p.reply)).toEqual(["once", "once"]);
  } finally {
    await f.close();
  }
});
