import { minimalOperations } from "../helpers/limitedRuntime.ts";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createRuntime } from "../../src/plugins/agentRuntime/core/registry.ts";
import type { RuntimeService } from "../../src/plugins/agentRuntime/service.ts";
import type { AgentAdapter } from "../../src/plugins/agents/types.ts";

it("接管历史的插件独占恢复、工具能力和后台入口，失败不向原提供方派发", async () => {
  const runtime = createRuntime();
  const calls: string[] = [];
  const service = (id: string) =>
    ({
      protocol: {
        acceptsSessionTools: () => id === "acp",
        openBackground: () => {
          calls.push(id);
          return Promise.reject(new Error("offline"));
        },
      },
    }) as unknown as RuntimeService;
  const adapter = { id: "example" } as AgentAdapter;
  runtime.register({
    id: "acp",
    isDefault: true,
    declarations: minimalOperations,
    service: service("acp"),
  });
  const off = runtime.register({
    id: "exclusive",
    declarations: minimalOperations,

    selected: (id) => id === adapter.id,
    service: service("exclusive"),
  });
  const { protocol } = runtime;
  expect(protocol.acceptsSessionTools!(adapter.id, "acp")).toBe(false);
  await expect(
    protocol.openHistory!("acp", adapter, "k", {}, {}),
  ).rejects.toThrow("offline");
  await expect(protocol.openBackground!(adapter, {}, {})).rejects.toThrow(
    "offline",
  );
  expect(calls).toEqual(["exclusive", "exclusive"]);
  expect(protocol.historyRuntime!("other", "acp")).toBe("acp");
  off();
  expect(protocol.historyRuntime!(adapter.id, "acp")).toBe("acp");
});

it("启动与用户级存储共用 CodeAgent 目录规则，代理和证书只设置在子进程", () => {
  const read = (name: string) =>
    readFileSync("src-tauri/src/" + name + ".rs", "utf8");
  for (const path of [
    "codeagent_sdk/install",
    "codeagent_credit",
    "codeagent_history",
    "codeagent_trace",
    "codeagent_delete",
    "session_metadata",
    "marketplace/credentials",
    "skill_library/mod",
    "mcp_management/codeagent",
    "turn_changes/journal",
  ]) {
    const source = read(path);
    expect(source, path).toContain("codeagent_config::root(");
    expect(source, path).not.toContain('"CODEAGENT_CONFIG_DIR"');
  }
  // 技能库在入口解析一次，列举、清理必须只使用注入的目录。
  expect(read("skill_library/mod")).toContain(
    "codeagent: crate::codeagent_config::root(&home)",
  );
  for (const leaf of ["catalog", "cleanup"]) {
    const source = read("skill_library/" + leaf);
    expect(source).toContain("loc.codeagent");
    expect(source).not.toMatch(/codeagent_config::root|CODEAGENT_CONFIG_DIR/);
  }
  const launcher = read("codeagent_sdk/launcher");
  // 宿主只认用户主目录。允许清除继承变量，不能读取它或把它传给子进程。
  const remove = '.env_remove("CODEAGENT_CONFIG_DIR")';
  expect(launcher).toContain(remove);
  for (const source of [read("codeagent_config"), launcher]) {
    expect(source.replaceAll(remove, "")).not.toContain(
      '"CODEAGENT_CONFIG_DIR"',
    );
  }
  expect(launcher).not.toMatch(/env::(?:set_var|remove_var)/);
  expect(launcher).toContain("configure_child(&mut command");
  expect(launcher.match(/\.spawn\(\)/g)).toHaveLength(1);
});

it("SDK 草稿预读仅允许查询模型与命令，不得建立会话或派发消息", async () => {
  const { SdkSession } =
    await import("../../src/plugins/codeagentSdk/sessions/session.ts");
  const calls: string[] = [];
  const session = new SdkSession({
    request(method) {
      calls.push(method);
      return Promise.resolve([]);
    },
    subscribe() {
      throw new Error("预读不能注册会话监听");
    },
  });
  session.prepareDraft("D:/draft", () => {});
  expect(calls.sort()).toEqual(["command.list", "provider.list"]);
  expect(session.sessionId).toBeNull();
  await session.closeSession();
});
