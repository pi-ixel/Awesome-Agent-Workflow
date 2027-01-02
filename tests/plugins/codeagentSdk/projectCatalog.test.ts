import { expect, it, vi } from "vitest";
import fixture from "../../fixtures/codeagent-1.2616.01.json";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";
import { sdkMessagePage, mergedReply } from "../../helpers/sdkMessagePage.ts";

type Row = Record<string, unknown>;
const model = "deepseek-v4.1-flash-1017";
const key = "w3/" + model;
const meta = { id: "s", directory: "D:/project", workspaceID: "ws" };
function setup(overrides: Record<string, (p: Row) => unknown> = {}) {
  const handlers: Record<string, (p: Row) => unknown> = {
    "session.create": () => meta,
    "session.get": () => meta,
    "session.status": () => ({ s: { type: "idle" } }),
    "session.messages": () => sdkMessagePage(),
    "config.get": () => ({ model }),
    "config.providers": () => fixture.catalog,
    "command.list": () => [],
    "question.list": () => [],
    "permission.list": () => [],
    "session.promptAsync": () => undefined,
    ...overrides,
  };
  const request = vi.fn((method: string, p: Row) =>
    Promise.resolve().then(() => {
      const f = handlers[method];
      if (!f) throw new Error(method + " 404");
      return f(p);
    }),
  );
  let send!: (v: Row) => void;
  const session = new SdkSession({
    request,
    subscribe: (_, listener) => {
      send = listener;
      return Promise.resolve(() => {});
    },
  });
  const calls = (method: string) =>
    request.mock.calls.filter(([k]) => k === method).map(([, p]) => p);
  async function prompt(n = 1, actual?: string) {
    const result = session.prompt("你好");
    await vi.waitFor(() =>
      expect(calls("session.promptAsync")).toHaveLength(n),
    );
    const p = calls("session.promptAsync")[n - 1]!;
    const emit = (type: string, props: Row) =>
      send({ type, properties: { sessionID: "s", ...props } });
    emit("session.status", { status: { type: "busy" } });
    if (actual)
      emit("message.updated", {
        info: {
          id: "answer",
          role: "assistant",
          sessionID: "s",
          providerID: "w3",
          modelID: actual,
          parentID: p.messageID,
          finish: "stop",
        },
      });
    emit("session.status", { status: { type: "idle" } });
    await result;
    return p.model;
  }
  return {
    session,
    calls,
    prompt,
    emit: (type: string, properties: Row) =>
      send({ type, properties: { sessionID: "s", ...properties } }),
  };
}
it("V01/V02 草稿直接查项目默认模型，手动刷新及恢复也使用 #740 的有效接口", async () => {
  const { session, calls } = setup();
  const ready = vi.fn();
  session.prepareDraft(meta.directory, ready);
  await vi.waitFor(
    () =>
      expect(ready).toHaveBeenCalledWith(
        expect.objectContaining({
          currentModelId: key,
          availableModels: [{ modelId: key, name: "DeepSeek-V4.1-Flash-1017" }],
        }),
      ),
    { timeout: 250 },
  );
  expect(calls("session.create")).toHaveLength(0);
  await session.newSession(meta.directory);
  await session.refreshModels(meta.directory);
  await session.recover();
  await vi.waitFor(() => expect(calls("config.providers")).toHaveLength(3));
  expect(calls("config.get")).toEqual(
    Array(3).fill({ directory: meta.directory }),
  );
  expect(calls("provider.list")).toHaveLength(0);
  await session.closeSession();
});
it("V02 新会话同名歧义时由服务选用，成功回复后下一次使用实际模型", async () => {
  const { session, prompt } = setup({
    "config.providers": () => ({
      providers: [
        ...fixture.catalog.providers,
        { id: "second", models: { [model]: { name: "同名" } } },
      ],
    }),
  });
  await session.newSession(meta.directory);
  expect(session.models?.currentModelId).toBeNull();
  expect(await prompt(1, model)).toBeUndefined();
  expect(session.models?.currentModelId).toBe(key);
  expect(await prompt(2)).toEqual({ providerID: "w3", modelID: model });
  await session.closeSession();
});
it("V03/V05 旧会话只使用最近成功主回复的完整标识，目录暂时不可读仍可续聊", async () => {
  const reply = (id: string, fields: Row) => {
    const row = mergedReply("s", id, "内容");
    Object.assign(row.info, { providerID: "w3", modelID: id, ...fields });
    return row;
  };
  const { session, prompt } = setup({
    "config.providers": () => {
      throw new Error("offline");
    },
    "session.messages": () =>
      sdkMessagePage([
        reply(model, {}),
        reply("tool", { finish: "tool-calls" }),
        reply("failed", { error: { name: "fail" } }),
        reply("summary", { agent: "compaction" }),
        reply("worker", { subagent: true }),
      ]),
  });
  await session.loadSession("s", meta.directory);
  expect(await prompt()).toEqual({ providerID: "w3", modelID: model });
  await session.closeSession();
});
it("V04 用户已明确选择，迟到的模型目录和实际回复不能重置选择", async () => {
  const { session, prompt } = setup({
    "config.providers": () => ({
      providers: [
        ...fixture.catalog.providers,
        { id: "one", models: { b: { name: "B" } } },
      ],
    }),
  });
  await session.newSession(meta.directory);
  await session.setModel("one/b");
  expect(await prompt(1, model)).toEqual({ providerID: "one", modelID: "b" });
  await session.refreshModels(meta.directory);
  expect(session.models?.currentModelId).toBe("one/b");
  await session.closeSession();
});
it("旧 ACP 会话按实际目录读技能，无真实工作区也能继续发送", async () => {
  const legacy = {
    ...meta,
    workspaceID: "default",
    projectWorkspaceID: "ws_project",
  };
  const { session, calls, emit, prompt } = setup({
    "session.get": () => legacy,
    "skill.list": () => [{ name: "demo" }],
  });
  await session.loadSession("s", meta.directory);
  emit("session.updated", { info: { ...meta, workspaceID: "default" } });
  expect(session.runtimeCatalog.scope).toBe("directory");
  expect(await session.runtimeCatalog.skills()).toEqual(["demo"]);
  expect(calls("skill.list")).toEqual([{ directory: meta.directory }]);
  await expect(session.runtimeCatalog.tools()).rejects.toThrow("工作区");
  for (const kind of ["get", "skills", "tools", "create"])
    expect(calls("workspaces." + kind)).toEqual([]);
  await prompt();
  expect(calls("session.promptAsync")[0]).toMatchObject({
    directory: meta.directory,
    sessionID: "s",
    permission_mode: "default",
  });
  expect(calls("session.create")).toHaveLength(0);
  emit("session.updated", { info: { ...meta, workspaceID: "other" } });
  await expect(session.runtimeCatalog.tools()).rejects.toThrow("工作区");
  await session.closeSession();
});

it("V16 两个工作区入口均按 data 分页，跨页去重，游标循环不能伪造完整清单", async () => {
  let loop = false;
  const page = (p: Row) =>
    p.cursor
      ? {
          data: [{ name: "demo" }, { name: "next" }],
          next_cursor: loop ? "c" : null,
        }
      : { data: [{ name: "demo" }], next_cursor: "c" };
  const { session, calls } = setup({
    "workspaces.tools": page,
    "workspaces.skills": page,
  });
  await session.loadSession("s", meta.directory);
  for (const kind of ["tools", "skills"] as const) {
    expect(await session.runtimeCatalog[kind]()).toEqual(["demo", "next"]);
    expect(calls("workspaces." + kind)).toEqual([
      { workspaceId: "ws" },
      { workspaceId: "ws", cursor: "c" },
    ]);
  }
  loop = true;
  await expect(session.runtimeCatalog.skills()).rejects.toThrow("游标");
  await session.closeSession();
});

it("V03/V04 会话报告模型高于项目默认，命令和普通消息共用选择，迟到的报告不覆盖手选", async () => {
  const { session, calls, prompt, emit } = setup({
    "session.command": () => ({
      info: { sessionID: "s", id: "a", role: "assistant", finish: "stop" },
      parts: [],
    }),
    "command.list": () => [{ name: "echo" }],
  });
  await session.newSession(meta.directory);
  const update = () =>
    emit("session.updated", {
      info: { ...meta, model: { providerID: "session", id: "model" } },
    });
  update();
  await session.prompt("/echo hi");
  expect(calls("session.command")[0]?.model).toBe("session/model");
  expect(await prompt()).toEqual({ providerID: "session", modelID: "model" });
  await session.setModel(key);
  update();
  expect(await prompt(2)).toEqual({ providerID: "w3", modelID: model });
  await session.closeSession();
});

it("V05 已知选项被项目移除后禁止发出请求，再次确认可用才恢复", async () => {
  let enabled = true;
  const { session, calls, prompt } = setup({
    "config.providers": () => (enabled ? fixture.catalog : { providers: [] }),
  });
  await session.newSession(meta.directory);
  await session.setModel(key);
  enabled = false;
  await session.refreshModels(meta.directory);
  await expect(session.prompt("请保留")).rejects.toMatchObject({
    outcome: "not_sent",
    requiresModelSelection: true,
  });
  expect(calls("session.promptAsync")).toHaveLength(0);
  enabled = true;
  await session.refreshModels(meta.directory);
  expect(await prompt()).toMatchObject({ providerID: "w3", modelID: model });
  await session.closeSession();
});

it.each(["skills", "tools"] as const)(
  "V16/V17 %s 允许空页，中途失败不会提交半页。失去工作区后拒绝过期记录",
  async (kind) => {
    let fail = false;
    const { session, emit, calls } = setup({
      ["workspaces." + kind]: (p) => {
        if (!p.cursor) return { data: [], next_cursor: "two" };
        if (fail) throw new Error("第二页失败");
        return fixture.workspacePageExample;
      },
    });
    await session.loadSession("s", meta.directory);
    expect(await session.runtimeCatalog[kind]()).toEqual(["demo"]);
    fail = true;
    await expect(session.runtimeCatalog[kind]()).rejects.toThrow("第二页失败");
    const change = vi.fn();
    const off = session.runtimeCatalog.subscribe(change);
    emit("session.updated", { info: { ...meta, workspaceID: null } });
    expect(change).toHaveBeenCalledWith(kind);
    await expect(session.runtimeCatalog[kind]()).rejects.toThrow("工作区");
    expect(calls("workspaces." + kind)).toHaveLength(4);
    off();
    await session.closeSession();
  },
);

it("草稿项目未指定模型时采用全局配置，容量缺失时只使用所选模型的上限", async () => {
  const budget: { used: number; available?: number } = { used: 73 };
  const { session, calls } = setup({
    "config.get": () => ({}),
    "global.config.get": () => ({ model: key }),
    "config.providers": () => ({
      providers: [
        {
          id: "w3",
          models: {
            [model]: { max_context_tokens: 128000 },
            other: { max_context_tokens: 1024 },
          },
        },
      ],
    }),
    "session.context": () => ({ session_id: "s", token_budget: budget }),
  });
  session.prepareDraft(meta.directory, () => {});
  await vi.waitFor(() => expect(session.models?.currentModelId).toBe(key));
  expect(calls("global.config.get")).toEqual([{}]);
  await session.newSession(meta.directory);
  expect(await session.extensions!.context()).toMatchObject({
    used: 73,
    capacity: 128000,
  });
  budget.available = 65536;
  expect(await session.extensions!.context()).toMatchObject({
    used: 73,
    capacity: 65536,
  });
  await session.closeSession();
});

it("新会话项目配置接口不可用时仍核对全局模型", async () => {
  const { session, calls } = setup({
    "config.get": () => {
      throw new Error("项目配置暂不可读");
    },
    "global.config.get": () => ({ model: key }),
  });
  session.prepareDraft(meta.directory, () => {});
  await vi.waitFor(() => expect(session.models?.currentModelId).toBe(key));
  expect(calls("global.config.get")).toEqual([{}]);
  await session.closeSession();
});
