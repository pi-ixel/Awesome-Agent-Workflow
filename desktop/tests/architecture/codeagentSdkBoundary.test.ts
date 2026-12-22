import { minimalOperations } from "../helpers/limitedRuntime.ts";
import { readFileSync, readdirSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createRuntime } from "../../src/plugins/agentRuntime/core/registry.ts";
import type { RuntimeService } from "../../src/plugins/agentRuntime/service.ts";
import type { AgentAdapter } from "../../src/plugins/agents/types.ts";
import { mergedReply, sdkMessagePage } from "../helpers/sdkMessagePage.ts";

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
    "session_delete/codeagent",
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

it("只有消息页适配器可以请求 session.messages，切换、回放及原生验收不能另行解包", () => {
  const owners = (root: string, files: RegExp) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => files.test(file))
      .flatMap((file) => {
        const source = readFileSync(root + "/" + file, "utf8");
        return Array.from(source.matchAll(/["'`]session\.messages["'`]/g), () =>
          file.replaceAll("\\", "/"),
        );
      })
      .sort();
  // 每个文件只能出现一次。传输层仅将消息读取列为可重连重试的只读请求。
  expect(owners("src", /\.[cm]?[jt]sx?$/)).toEqual([
    "plugins/codeagentSdk/sessions/messagePage.ts",
    "plugins/codeagentSdk/sessions/transport.ts",
  ]);
  expect(owners("src-tauri/src/codeagent_sdk", /\.rs$/)).toEqual([
    "routes.rs",
    "tests.rs",
    "verification/message_pages.rs",
  ]);
});

it("仅消息页使用 data 与 cursor，审批、问答和会话列表仍要求数组", async () => {
  const { rows } =
    await import("../../src/plugins/codeagentSdk/sessions/sessionMessages.ts");
  const { readMessagePage } =
    await import("../../src/plugins/codeagentSdk/sessions/messagePage.ts");
  const page = { data: [], cursor: { previous: null, next: null } };
  expect(() => rows(page)).toThrow("列表格式无效");
  expect(rows([])).toEqual([]);
  const params = { directory: "/p", sessionID: "s", limit: 10 };
  const transport = (response: unknown) => ({
    request: () => Promise.resolve(response),
    subscribe: () => {
      throw new Error("读取消息不能建立订阅");
    },
  });
  await expect(readMessagePage(transport(page), params)).resolves.toMatchObject(
    { data: [] },
  );
  await expect(readMessagePage(transport([]), params)).rejects.toThrow(
    "格式不兼容",
  );
});

it("切换只恢复当前会话，运行接口不提供跨项目历史抽查或跨协议逐条比对", () => {
  for (const group of [
    "agentRuntime",
    "acpRuntime",
    "codeagentSdk",
    "project/sessions",
  ]) {
    const root = "src/plugins/" + group;
    const offenders = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) =>
        /\b(?:checkHistory|HistoryCheck|verifyTranscript|switchTranscript)\b/.test(
          readFileSync(root + "/" + file, "utf8"),
        ),
      );
    expect(offenders, group).toEqual([]);
  }
  const sessions = "src/plugins/project/sessions/";
  const coordinator = readFileSync(sessions + "sessionCoordinator.ts", "utf8");
  const restore = coordinator.slice(
    coordinator.indexOf("async function restoreCurrentSessionForSwitch("),
    coordinator.indexOf("function discardSwitchSession("),
  );
  expect(restore).toContain("isProjectSession(");
  expect(restore).toContain("initializeRelatedScope(");
  expect(restore).not.toMatch(/sessionsByPath|catalogStore|preloadSessionList/);
  const replay = readFileSync(sessions + "restoreForSwitch.ts", "utf8");
  expect(replay).toContain("hadHistory: boolean");
  expect(replay).not.toMatch(/\.items\b|\bSessionItem\b|JSON\.stringify/);
  expect(replay).toContain("candidate.session.sessionId !== sessionId");
});

it("分页和重连共用合并消息归属规则，分页 ID 与流式片段 ID 分开", async () => {
  const { readMessagePage } =
    await import("../../src/plugins/codeagentSdk/sessions/messagePage.ts");
  const { readHistory, SessionMessages, coversStream } =
    await import("../../src/plugins/codeagentSdk/sessions/sessionMessages.ts");
  const row = mergedReply("s", "outer", "回答");
  const params = { directory: "/p", sessionID: "s", limit: 10 };
  const wire = {
    request: () => Promise.resolve(sdkMessagePage([row])),
    subscribe: () => {
      throw new Error("不能订阅");
    },
  };
  const sample = () => readMessagePage(wire, params);
  const load = () => readHistory(wire, "/p", "s", () => true);
  const { data } = await sample();
  const { entries } = await load();
  expect(entries).toEqual(data);
  const events: unknown[] = [];
  const projection = new SessionMessages("s", (event) => events.push(event));
  projection.history(entries, "replay");
  projection.history(entries, "replay");
  expect(
    events.filter((event) => (event as { text?: string }).text),
  ).toMatchObject([
    { messageId: "raw-outer", text: "思考" },
    { messageId: "outer", text: "回答" },
  ]);
  expect(
    coversStream([], entries, [
      {
        type: "message.updated",
        props: { info: { id: "raw-outer", sessionID: "s", role: "assistant" } },
      },
      {
        type: "message.part.delta",
        props: { messageID: "raw-outer", partID: "r-outer", delta: "思考" },
      },
    ]),
  ).toBe(true);
  expect(
    coversStream([], entries, [
      {
        type: "message.part.delta",
        props: { messageID: "outer", partID: "r-outer", delta: "思考" },
      },
    ]),
  ).toBe(false);
  row.parts[0]!.sessionID = "other";
  await expect(sample()).rejects.toThrow("消息片段");
  await expect(load()).rejects.toThrow("消息片段");
});

it("SDK 仅由 Rust 会话宿主按项目目录取得工作区，前端不能创建或指定原生绑定", () => {
  const root = "src/plugins/codeagentSdk";
  const illegal = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .filter((name) =>
      /\bworkspaces\.create\b|\bworkspaceID\s*:/.test(
        readFileSync(root + "/" + name, "utf8"),
      ),
    );
  expect(illegal).toEqual([]);
  const scope = readFileSync("src-tauri/src/codeagent_sdk/scope.rs", "utf8");
  expect(scope).toContain('p.contains_key("workspaceID")');
  const sdk = "src-tauri/src/codeagent_sdk";
  // 创建和查询绑定只能由项目层发起。路由表和目录查询白名单只声明能力。
  const owners = readdirSync(sdk, { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter(
      (name) =>
        name.endsWith(".rs") &&
        !/(^|\/)(tests|verification)(\/|\.rs)|_tests\.rs/.test(name),
    )
    .filter((name) =>
      /\.request\(\s*"workspaces\.(?:create|list|get)"/.test(
        readFileSync(sdk + "/" + name, "utf8"),
      ),
    );
  expect(owners).toEqual(["project_workspace.rs"]);
  const project = readFileSync(sdk + "/project_workspace.rs", "utf8");
  expect(project).toContain("additional_roots");
  expect(project).toContain("workspaces.create");
  expect(project).toContain("indexed_sessions(");
  expect(scope).not.toMatch(
    /saved_roots|composer\.json|indexed_sessions\(|\.workspace_info\(/,
  );
  expect(
    readFileSync("src/plugins/project/sessions/sessionCoordinator.ts", "utf8"),
  ).not.toContain("restoredDirectories(");
  expect(scope).not.toContain('request("workspaces.');
  expect(
    readFileSync("src-tauri/src/codeagent_sdk/routes.rs", "utf8"),
  ).toContain('key == "workspaceId" && id.trim() == "default"');
});

it("所有多目录项目按记录补绑，不限定样本名称和目录数量，待历史恢复后提交", () => {
  const rust = "src-tauri/src/codeagent_sdk";
  const source = (path: string) => readFileSync(path, "utf8");
  expect(source(rust + "/mod.rs")).toMatch(
    /#\[cfg\(test\)\]\s*mod verification;/,
  );
  for (const root of [rust, "src/plugins/codeagentSdk"]) {
    const owners = readdirSync(root, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => /\.(?:rs|tsx?)$/.test(file))
      .filter((file) =>
        /codeagent-server\.jsonl|\.cac\/projects/.test(
          source(root + "/" + file),
        ),
      );
    expect(owners).toEqual(
      root === rust
        ? [
            "binding.rs",
            "serve_tests.rs",
            "tests/workspace.rs",
            "verification/binding.rs",
            "verification/project_batch.rs",
          ]
        : [],
    );
  }
  const binding = source(rust + "/binding.rs");
  const scope = source(rust + "/scope.rs");
  const repair = source(rust + "/workspace_recovery.rs");
  const production =
    binding + scope + repair + source(rust + "/project_workspace.rs");
  expect(production).not.toMatch(
    /AAW-748-|AgentSpace|binding::trial|std::env::temp_dir\(|let \[other\] = roots/,
  );
  expect(source(rust + "/mod.rs")).toMatch(
    /#\[cfg\(test\)\]\s*mod serve_tests;/,
  );
  expect(repair.replace(/\s+/g, "")).toMatch(
    /running\.spec\.native[\s\S]*?drop\(running\)[\s\S]*?WorkspaceUpdate::prepare[\s\S]*?self\.launch\([\s\S]*?verify_workspace[\s\S]*?update\.commit\(/,
  );
  expect(scope).toMatch(
    /Pending::begin[\s\S]*?resolve_project_binding[\s\S]*?\.stage\(/,
  );
  expect(scope).toMatch(
    /\.commit\(\)[\s\S]*?state\.pending = None;[\s\S]*?\.migrate\(/,
  );
  expect(binding).not.toContain('== "1.2616.01"');
  expect(scope).toMatch(/state\.pending\.is_some\(\) && writes_session/);
  expect(binding).toMatch(/impl Drop for Pending[\s\S]*?recover\(/);
  const sdk = "src/plugins/codeagentSdk/sessions/";
  expect(source(sdk + "session.ts")).toMatch(
    /await this\.bind\([\s\S]*?onSessionReady[\s\S]*?await this\.confirmBinding/,
  );
  expect(source(sdk + "provider.ts")).toMatch(
    /await candidate\.session\.confirmBinding[\s\S]*?finishHandoff\(publish/,
  );
  const stage = binding.slice(
    binding.indexOf("fn stage_from("),
    binding.indexOf("pub fn recover("),
  );
  expect(stage).toMatch(
    /check_persisted\([\s\S]*?locked_file\(&path\)[\s\S]*?create_new\(&backup\)[\s\S]*?sync_all\([\s\S]*?fs::rename\(temp\.into_temp_path\(\),\s*&path\)/,
  );
  expect(stage).not.toMatch(
    /read_to_end|fs::read\(&path|held\(&path|read_to_string/,
  );
  expect(stage).not.toMatch(/\.replace(?:n|_all)?\(/);
});

it("补绑在项目层识别有效历史，空壳过滤不影响 ACP 和侧栏的共享索引", () => {
  const project = readFileSync(
    "src-tauri/src/codeagent_sdk/project_workspace.rs",
    "utf8",
  );
  const sessions = project.slice(
    project.indexOf("fn project_sessions("),
    project.indexOf("fn migrate_siblings("),
  );
  expect(sessions).toContain("indexed_sessions(");
  expect(sessions).toContain("has_message_snapshot(");
  expect(sessions).not.toMatch(/remove_file|remove_dir|write_record/);
  const layout = readFileSync("src-tauri/src/session_layout.rs", "utf8");
  const indexes = layout.slice(
    layout.indexOf("fn indexed_sessions("),
    layout.indexOf("fn display_slash_path("),
  );
  expect(indexes).not.toMatch(/has_message_snapshot|messages\.json/);
  for (const mode of ["Mode::Acp", "Mode::Sdk", "legacy_directory("]) {
    expect(project).toContain(mode);
  }
});

it("项目持有关联目录，会话只存引用，历史查找共享长行读取入口", () => {
  const sdk = "src-tauri/src/codeagent_sdk/";
  const project = readFileSync(sdk + "project_workspace.rs", "utf8");
  const identity = project.slice(
    project.indexOf("fn identity_record("),
    project.indexOf("fn migrate("),
  );
  expect(identity).toContain('"workspace"');
  expect(identity).not.toMatch(/"roots"|"additional_roots"/);
  const history = readFileSync("src-tauri/src/codeagent_history.rs", "utf8");
  const verify = history.slice(
    history.indexOf("fn verify("),
    history.indexOf("fn project_slug("),
  );
  expect(verify).toContain("line(&mut");
  expect(verify).not.toMatch(/16\s*\*\s*1024/);
  const repair = readFileSync(sdk + "workspace_recovery.rs", "utf8");
  expect(repair).not.toContain("lease.session.is_some()");
  expect(repair).toContain('"session.status"');
  expect(repair).toContain("owns_workspace");
});

it("V23/V25 模型、工作区分页与双 ID 流只由 SDK 解析，业务和共享视图不读原始字段", () => {
  const protocol =
    /\b(?:config\.providers|workspaces\.(?:tools|skills)|display_name|next_cursor|message\.part\.(?:delta|updated))\b/;
  for (const example of [
    'request("config.providers", {})',
    'request("workspaces.tools", p)',
    'row["display_name"]',
    "const { next_cursor } = page",
    'type === "message.part.delta"',
  ])
    expect(example).toMatch(protocol);
  expect("item.modelId").not.toMatch(protocol);
  for (const dir of [
    "src/contracts/agent",
    "src/plugins/agentRuntime",
    "src/plugins/project",
    "src/plugins/mcp",
    "src/plugins/skills",
    "src/shared/ui",
    "src/plugins/codeagentSdk",
  ]) {
    const banned = dir.endsWith("codeagentSdk")
      ? /\bprovider\.list\b/
      : protocol;
    const violations = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
      .filter((file) => banned.test(readFileSync(dir + "/" + file, "utf8")));
    expect(violations, dir).toEqual([]);
  }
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
  await vi.waitFor(() =>
    expect(session.catalogState.models).not.toBe("pending"),
  );
  expect(calls.sort()).toEqual([
    "command.list",
    "config.get",
    "config.providers",
    "global.config.get",
  ]);
  expect(session.sessionId).toBeNull();
  await session.closeSession();
});

it("SDK 流事件和轮询使用同一审批入口，UI 撤回不能替用户发送拒绝", () => {
  const root = "src/plugins/codeagentSdk/sessions";
  const owners = (pattern: RegExp) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => pattern.test(readFileSync(root + "/" + file, "utf8")));
  expect(owners(/["']permission\.reply["']/)).toEqual([
    "sessionInteractions.ts",
  ]);
  expect(owners(/\bsdkPermission\s*:/)).toEqual(["permission.ts"]);
  const lifecycle = readFileSync(root + "/sessionInteractions.ts", "utf8");
  expect(lifecycle).toMatch(/handle\([\s\S]*?this\.ask\(kind, props\)/);
  expect(lifecycle).toMatch(/reconcile\([\s\S]*?this\.ask\(kind, item\)/);
  expect(lifecycle).not.toMatch(/JSON\.stringify\((?:props|previous)\)/);
  expect(lifecycle).toMatch(/outcome === "cancelled"\) return null/);
  const session = readFileSync(root + "/session.ts", "utf8");
  expect(session).toMatch(
    /beforeRestoreCommit\?\.\(\)[\s\S]*?await this\.confirmBinding\(\)/,
  );
});

it("SDK 会话写入和临时插件必须通过 Rust 归属与激活检查", () => {
  const rust = (file: string) =>
    readFileSync("src-tauri/src/" + file + ".rs", "utf8");
  const host = rust("codeagent_sdk/mod");
  const scope = rust("codeagent_sdk/scope");
  const launch = rust("codeagent_sdk/launcher");
  expect(host).toMatch(
    /!scope::catalog_read\(&method\)[\s\S]*?host\.request\(/,
  );
  expect(host).toMatch(
    /scope\.check\(\)\?[\s\S]*?sdk_plugins\([\s\S]*?scope::Session::new\(/,
  );
  expect(host).toMatch(
    /scope::writes_session\(method\)[\s\S]*?\.claim\([\s\S]*?session\.request_with_host\(/,
  );
  expect(scope).toMatch(
    /self\.check\(method,\s*&p\)\?[\s\S]*?self\.plugins\.enable\(\)\?/,
  );
  expect(scope).toMatch(
    /self\.created\.load\([\s\S]*?\.request\("mcp.connect"/,
  );
  const gateway = rust("codeagent_sdk/gateway");
  expect(host).toMatch(
    /\.reuse\(&spec\)[\s\S]*?gateway::Gateway::start[\s\S]*?spec\.start\(gateway\)/,
  );
  expect(host).not.toMatch(
    /scope::plugin_files|spec\.plugin_dir|lease\._private/,
  );
  expect(launch.slice(0, launch.indexOf("enum Source"))).not.toMatch(
    /plugin_dir|session_id|token/,
  );
  expect(gateway).toMatch(
    /scope::plugin_files[\s\S]*?127\.0\.0\.1|127\.0\.0\.1[\s\S]*?scope::plugin_files/,
  );
  expect(gateway).toMatch(
    /\.writers[\s\S]*?Arc::ptr_eq[\s\S]*?\.take_call\([\s\S]*?cancel\.cancelled\([\s\S]*?\.forward\(/,
  );
  expect(gateway).not.toMatch(/active_window|active_session|Mcp-Session-Id/i);
  expect(launch).toContain('"--plugin-dir"');
  expect(launch).not.toContain("--mcp-config");
  const management = rust("mcp_management/mod");
  expect(management).toContain("managed::project::inventory(");
  expect(management).not.toContain("managed::project::sync(");
  const layout = rust("session_layout");
  expect(layout).toContain("session_runtime_store::checked(");
  expect(layout).toContain("agents/codeagent/runtimes");
  expect(rust("usage_statistics")).toContain("join_runtimes(");
});

it("草稿选择由 Rust 核对两侧版本，只有会话切换提交后才能更新输入框", () => {
  const read = (name: string) => readFileSync(name, "utf8");
  const service = read("src-tauri/src/session_runtime_store.rs");
  expect(service).toMatch(
    /draft_token\(owner,[\s\S]*?d\.token != token[\s\S]*?publish_file\(&source/,
  );
  const store = read("src/plugins/project/sessions/runtimeStore.ts");
  expect(store).toMatch(
    /await storage\.flush\(\)[\s\S]*?session_runtime_activate/,
  );
  expect(store).toMatch(/afterCommit\.push[\s\S]*?notifyDraftSelected/);
  const coordinator = read(
    "src/plugins/project/sessions/sessionCoordinator.ts",
  );
  expect(coordinator).toMatch(
    /await protocol\.commitSwitch[\s\S]*?for \(const applyDraft of afterCommit\)/,
  );
});

it("会话上下文与变更须经过绑定检查，项目清单不能查询会话用量或执行工具", () => {
  const read = (name: string) =>
    readFileSync("src-tauri/src/codeagent_sdk/" + name + ".rs", "utf8");
  const scope = read("scope");
  const catalog = scope.slice(
    scope.indexOf("fn catalog_read"),
    scope.indexOf("impl Session {"),
  );
  for (const read of ["session.context", "session.diff"]) {
    expect(catalog).not.toContain(read);
    expect(scope.slice(scope.indexOf("fn check(&self, method"))).toContain(
      '"' + read + '"',
    );
  }
  expect(catalog).not.toContain("mcp.connect");
  const activate = scope.slice(
    scope.indexOf("fn initialize_plugins"),
    scope.indexOf("fn connect_plugin"),
  );
  expect(activate).toMatch(
    /tempdir\(\)[\s\S]*"session.create"[\s\S]*"session.delete"[\s\S]*"session.list"/,
  );
  expect(activate).not.toMatch(/session\.(?:prompt|command)|\.remember\(/);
  const rust = read("mod");
  expect(rust).toContain("VisualGuideHost");
  expect(rust).toContain("TaskBoardToolsHost");
  expect(rust).toContain("BrowserHost");
  expect(rust).toContain("validated_builtin");
});

it("SDK 目录请求不能携带工作区 ID 作为路由名，静默核查只读且不重发", () => {
  const rust = "src-tauri/src/codeagent_sdk/";
  const read = (path: string) => readFileSync(path, "utf8");
  const scope = read(rust + "scope.rs");
  expect(scope).toContain('p.contains_key("workspace")');
  expect(scope).not.toMatch(/\.insert\("workspace"\./);
  expect(read(rust + "mod.rs")).toMatch(
    /can_subscribe\(workspace\.as_deref\(\)\)[\s\S]*?service\.stream\(directory\)/,
  );
  const session = read("src/plugins/codeagentSdk/sessions/session.ts");
  const start = session.indexOf("private watchReply(");
  const observer = session.slice(start, session.indexOf("\n  }", start));
  expect(observer).toContain("readMessagePage(");
  expect(observer).toMatch(/parentID\s*===\s*turn\.messageID/);
  expect(observer).not.toMatch(/promptAsync|session\.abort|this\.send\(/);
});
