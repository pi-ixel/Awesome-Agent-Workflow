// 仅供本机契约测试。模拟 CLI 的标准输出就绪协议，兼容旧版发现文件。
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";

// 独立 serve 测试将同一份脱敏样本随脚本一起拷贝到隔离目录。
const sampleName = "codeagent-1.2616.01.json";
const localSample = new URL(sampleName, import.meta.url);
const sample = JSON.parse(
  readFileSync(
    existsSync(localSample)
      ? localSample
      : new URL("../tests/fixtures/" + sampleName, import.meta.url),
    "utf8",
  ),
);

const { AAW_CODEAGENT_DISCOVERY: manifest, AAW_CODEAGENT_MOCK_LOG: log } =
  process.env;
// 既支持 node mock-codeagent-sdk.mjs serve，也支持原生宿主调用临时目录中的 node serve。
const hasSubcommand = process.argv[2] === "serve";
const isServe = hasSubcommand || basename(process.argv[1]) === "serve";
const { values } = parseArgs({
  args: process.argv.slice(hasSubcommand ? 3 : 2),
  options: {
    host: { type: "string" },
    port: { type: "string" },
    "config-dir": { type: "string" },
    "plugin-dir": { type: "string" },
    "invalid-token": { type: "boolean" },
    "fixture-history": { type: "string" },
  },
});
const configDir = isServe
  ? values["config-dir"]
  : process.env.AAW_CODEAGENT_CONFIG_DIR;
if (!configDir || !isAbsolute(configDir))
  throw new Error("模拟服务需要绝对配置目录");
if (isServe) {
  if (
    process.env.CODEAGENT_CONFIG_DIR !== undefined ||
    manifest ||
    process.env.AAW_CODEAGENT_LAUNCH ||
    values.host !== "127.0.0.1" ||
    values.port !== "0"
  )
    throw new Error("模拟 CLI 仅支持自动启动和本机动态端口");
} else if (!manifest || !isAbsolute(manifest) || existsSync(manifest)) {
  throw new Error("模拟服务需要私有发现路径");
}
const token = randomBytes(32).toString("hex");
const fixtureHistory = values["fixture-history"];
const version = fixtureHistory ? "1.2616.01" : "1.0.0-aaw-mock";
const prefix = isServe ? "/api/v2" : "/api/v1";
const scopes = new Map();
const globalStreams = new Set();
const globalConfig = { model: "mock/test" };
const workspaces = new Map();
// 仅 Rust 进程测试传入临时目录中的 JSONL。工作区随进程加载，历史随打开加载。
if (fixtureHistory) {
  const state = readFileSync(
    join(configDir, "state", "codeagent-server.jsonl"),
    "utf8",
  );
  for (const line of state.trim().split(/\r?\n/)) {
    const row = JSON.parse(line);
    workspaces.set(row.id, row);
  }
}
const skills = new Map();

function record(entry) {
  if (log)
    appendFileSync(
      log,
      JSON.stringify({ pid: process.pid, time: Date.now(), ...entry }) + "\n",
    );
}

// #748 的重启场景。只读旧会话没有完成 MCP 首次初始化，连接前须建立零消息会话。
const activation = { created: 0, removed: 0, messages: 0, connected: 0 };
let temporary;
function scopeFor(directory, workspace) {
  const id = JSON.stringify([directory, workspace]);
  if (!scopes.has(id)) {
    scopes.set(id, {
      directory,
      workspace,
      sessions: new Map(),
      streams: new Set(),
      config: {},
      mcp: new Map(),
      permissions: new Map(),
      questions: new Map(),
    });
  }
  return scopes.get(id);
}

function send(stream, event) {
  const bytes = Buffer.from(
    "event: message\r\ndata: " + JSON.stringify(event) + "\r\n\r\n",
  );
  const at = bytes.indexOf("中");
  if (at < 0) {
    stream.write(bytes);
    return;
  }
  stream.write(bytes.subarray(0, at + 1));
  stream.write(bytes.subarray(at + 1));
}

function emit(scope, type, properties = {}) {
  const event = { id: randomUUID(), type, properties };
  for (const stream of scope.streams) send(stream, event);
  for (const stream of globalStreams)
    send(stream, {
      directory: scope.directory,
      workspace: scope.workspace,
      payload: event,
    });
}

function subscribe(streams, response) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  response.write(": ready\n\n");
  send(response, { type: "server.connected", properties: {} });
  streams.add(response);
  const pulse = setInterval(
    () =>
      send(response, {
        type: "server.heartbeat",
        properties: { intervalMs: 10000 },
      }),
    10000,
  );
  response.on("close", () => {
    clearInterval(pulse);
    streams.delete(response);
  });
}

function status(scope, session, type) {
  session.status = { type };
  emit(scope, "session.status", {
    sessionID: session.info.id,
    status: session.status,
  });
  if (type === "idle")
    emit(scope, "session.idle", { sessionID: session.info.id });
}

function create(scope, body, parent) {
  const id = "ses_" + randomUUID();
  const info = {
    id,
    directory: scope.directory,
    projectID: "default",
    workspaceID: body.workspaceID || parent?.info.workspaceID || "default",
    permission_mode: body.permission_mode ?? parent?.info.permission_mode,
    parentID: parent?.info.id || body.parentID,
    title: body.title || "模拟会话",
    model: { providerID: "mock", id: "test" },
    time: { created: Date.now(), updated: Date.now() },
  };
  const messages = [];
  if (parent) {
    for (const previous of parent.messages) {
      const copy = structuredClone(previous);
      copy.info.sessionID = id;
      for (const part of copy.parts) part.sessionID = id;
      messages.push(copy);
      if (previous.info.id === body.messageID) break;
    }
  }
  scope.sessions.set(id, { info, messages, status: { type: "idle" } });
  // 模拟原生会话跨受管进程重启保留，同目录的空闲句柄可继续使用。
  if (fixtureHistory)
    writeFileSync(
      join(configDir, id + ".json"),
      JSON.stringify({ info, messages }),
    );
  emit(scope, "session.created", { sessionID: id, info });
  return info;
}

// 使用隔离原生窗口的真实 MCP 入口。仅模拟 SDK 回传调用身份，不记录令牌、参数或工具返回内容。
async function checkDesktopTools(scope, session) {
  const config = JSON.parse(
    readFileSync(join(values["plugin-dir"], ".mcp.json"), "utf8"),
  );
  const { url, headers } = config.mcpServers.session;
  if (!url.startsWith("http://127.0.0.1:")) throw new Error("仅允许本机工具");
  const sessionID = session.info.id;
  async function call(name, input) {
    const callID = randomUUID();
    const part = {
      id: randomUUID(),
      type: "tool",
      sessionID,
      messageID: "msg_" + randomUUID(),
      tool: "mcp__plugin_aaw_session__" + name,
      callID,
      state: { status: "running", input, time: { start: Date.now() } },
    };
    emit(scope, "message.part.updated", { sessionID, part });
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: input, _meta: { sessionID, callID } },
    };
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const result = (await response.json()).result;
    const ok = !!result && !result.isError;
    part.state.status = ok ? "completed" : "error";
    part.state.time.end = Date.now();
    emit(scope, "message.part.updated", { sessionID, part });
    if (!ok) throw new Error("工具未成功");
    return result.content[0].text;
  }
  const services = JSON.parse(await call("list", {}));
  const guide = await call("call", {
    server: "aaw-visual",
    tool: "visual_demo",
    arguments: {},
  });
  record({
    tools:
      services.includes("aaw-visual") && services.includes("aaw-task-board"),
    visual: guide.includes("visual"),
  });
}

function finish(scope, session, text = "中文回复", merged = false) {
  const sessionID = session.info.id;
  const messageID = "msg_" + randomUUID();
  const [thought, answer] = sample.streamBlocks;
  const part = { sessionID, messageID, id: answer.id, type: answer.type, text };
  const info = {
    id: messageID,
    sessionID,
    parentID: session.userID,
    role: "assistant",
    time: { created: Date.now(), completed: Date.now() },
    finish: "stop",
    tokens: sample.tokens,
    modelID: "test",
    providerID: "mock",
  };
  // 与 1.2616.01 的合并回放一致。思考来自同轮的另一条原始记录。
  const reasoning = {
    sessionID,
    messageID: merged ? "msg_" + randomUUID() : messageID,
    id: thought.id,
    type: thought.type,
    text: thought.chunks.join(""),
  };
  const assistant = { info, parts: [reasoning, part] };
  session.messages.push(assistant);
  session.info.time.updated = Date.now();
  emit(scope, "message.updated", { sessionID, info });
  for (const [block, snapshot] of [
    [thought, reasoning],
    [answer, part],
  ]) {
    emit(scope, "message.part.updated", {
      sessionID,
      part: { ...snapshot, text: "" },
      time: Date.now(),
    });
    const chunks =
      snapshot.text === block.chunks.join("") ? block.chunks : [snapshot.text];
    for (const delta of chunks) {
      emit(scope, "message.part.delta", {
        sessionID,
        messageID: snapshot.messageID,
        partID: block.partID,
        field: block.field,
        delta,
      });
    }
    emit(scope, "message.part.updated", {
      sessionID,
      part: snapshot,
      time: Date.now(),
    });
  }
  status(scope, session, "idle");
  return assistant;
}

function ask(scope, session, kind) {
  const id = kind + "_" + randomUUID();
  const sessionID = session.info.id;
  const item =
    kind === "permission"
      ? {
          id,
          sessionID,
          permission: "read",
          patterns: ["fixture.txt"],
          metadata: {},
          always: [],
        }
      : {
          id,
          sessionID,
          questions: [
            {
              header: "模拟问答",
              question: "继续？",
              multiSelect: false,
              options: [{ label: "继续", description: "完成本轮" }],
            },
          ],
        };
  (kind === "permission" ? scope.permissions : scope.questions).set(id, item);
  emit(scope, kind + ".asked", item);
}

// #766 同一条 Bash 审批在事件里给出命令，在清单中把建议规则放入 patterns。
// 命令仅作预览样本，模拟服务不执行它。
function askBash(scope, session) {
  const request = {
    id: "perm_" + randomUUID(),
    sessionID: session.info.id,
    permission: "Bash",
    metadata: { command: "powershell -Command Get-Location" },
  };
  const suggestions = [{ type: "addRules", rules: [{ toolName: "Bash" }] }];
  scope.permissions.set(request.id, {
    ...request,
    callID: "call_" + randomUUID(),
    messageID: session.userID,
    patterns: suggestions,
  });
  record({ bashRequest: request.id });
  status(scope, session, "requires_action");
  emit(scope, "permission.asked", {
    ...request,
    patterns: [],
    permissionSuggestions: suggestions,
  });
}

async function serve(request, response) {
  const reply = (value, code = 200) => {
    response.writeHead(code, { "Content-Type": "application/json" });
    response.end(code === 204 ? undefined : JSON.stringify(value));
  };
  const url = new URL(request.url, "http://127.0.0.1");
  if (!url.pathname.startsWith(prefix + "/")) return reply(false, 404);
  const path = url.pathname.slice(prefix.length);
  const method = request.method;
  const isHealth = method === "GET" && path === "/global/health";
  if (
    !(isServe && isHealth) &&
    request.headers.authorization !== "Bearer " + token
  ) {
    return reply(false, 401);
  }
  if (
    isServe &&
    method === "GET" &&
    path === "/session" &&
    url.searchParams.get("scope") !== "project"
  )
    return reply(false, 400);
  const directory = url.searchParams.get("directory");
  const workspace = url.searchParams.get("workspace");
  const scope = scopeFor(directory, workspace);
  const bytes = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) return reply(false, 413);
    bytes.push(chunk);
  }
  const body = bytes.length ? JSON.parse(Buffer.concat(bytes).toString()) : {};
  record({
    method,
    path,
    ...(method === "POST" &&
      path.startsWith("/permission/") && { approvalReply: body.reply }),
    ...(workspace && { workspaceRoute: true }),
    ...(body.workspaceID && {
      boundRoots: workspaces.get(body.workspaceID)?.additional_roots?.length,
    }),
    hasAuth: !!request.headers.authorization,
    limit: url.searchParams.get("limit"),
  });
  if (isHealth) return reply({ healthy: true, version });
  if (method === "GET" && path === "/global/event")
    return subscribe(globalStreams, response);
  const [, resource, id, action] = path.split("/").map(decodeURIComponent);
  if (
    fixtureHistory &&
    method === "GET" &&
    resource === "session" &&
    id &&
    !action
  ) {
    if (/^ses_[a-f0-9-]+$/.test(id) && !scope.sessions.has(id)) {
      const path = join(configDir, id + ".json");
      if (existsSync(path)) {
        const saved = JSON.parse(readFileSync(path, "utf8"));
        if (saved.info.directory === directory)
          scope.sessions.set(id, { ...saved, status: { type: "idle" } });
      }
    }
    const history = /^history_[0-9]+$/.test(id)
      ? join(dirname(fixtureHistory), id + ".jsonl")
      : fixtureHistory;
    const [init, ...messages] = readFileSync(history, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    if (init.sessionId === id && !scope.sessions.has(id)) {
      const info = {
        id,
        directory: init.cwd,
        time: { created: 1, updated: 1 },
        workspaceID: init.workspaceID,
        permission_mode: "default",
      };
      scope.sessions.set(id, { info, messages, status: { type: "idle" } });
    }
  }
  // 管理接口只改动本进程内存，模拟安装时不会下载或执行用户指定的配置。
  if (path === "/global/config") {
    if (method === "PATCH") Object.assign(globalConfig, body);
    if (method === "PATCH" || method === "GET") return reply(globalConfig);
  }
  if (path === "/provider/auth" && method === "GET")
    return reply({ mock: [{ type: "api_key", label: "测试密钥" }] });
  if (resource === "workspaces") {
    const page = (data) => ({ data, next_cursor: null });
    if (!id && method === "POST") {
      const existing = [...workspaces.values()].find(
        (item) => item.cwd === body.cwd,
      );
      if (existing) return reply(existing);
      const item = { id: "ws_" + randomUUID(), ...body };
      workspaces.set(item.id, item);
      return reply(item);
    }
    if (!id && method === "GET") return reply(page([...workspaces.values()]));
    if (!workspaces.has(id) || method !== "GET") return reply(false, 404);
    if (!action) return reply(workspaces.get(id));
    if (action === "skills" || action === "tools")
      return reply(
        url.searchParams.get("cursor") === "next+page="
          ? sample.workspacePageExample
          : {
              data: [{ name: action === "tools" ? "read" : "sample" }],
              next_cursor: "next+page=",
            },
      );
    const name = {
      agents: "mock",
      commands: "echo",
    }[action];
    return name ? reply(page([{ name }])) : reply(false, 404);
  }
  if (resource === "skills") {
    if (id === "exists" && method === "GET")
      return reply({
        success: true,
        data: { isExist: skills.has(url.searchParams.get("id")) },
      });
    if (id === "add" && method === "POST") {
      skills.set(body.id, { name: body.id, enabled: true });
      return reply({ success: true, version: "1.0.0" });
    }
    const item = skills.get(body.id);
    if (item && method === "POST" && ["enable", "disable"].includes(id))
      item.enabled = id === "enable";
    else if (item && method === "DELETE" && !id) skills.delete(body.id);
    else return reply(false, 404);
    return reply({ success: true, message: "ok" });
  }
  if (resource === "session" && action === "diff" && method === "GET") {
    const known = [...scopes.values()].some((s) => s.sessions.has(id));
    return known
      ? reply([
          {
            file: "fixture.txt",
            status: "modified",
            additions: 1,
            deletions: 0,
          },
        ])
      : reply(false, 404);
  }
  if (!directory || !isAbsolute(directory)) return reply(false, 400);
  if (path === "/config") {
    if (method === "PATCH") Object.assign(scope.config, body);
    if (method === "GET" || method === "PATCH")
      return reply({ ...globalConfig, ...scope.config });
  }
  if (path === "/config/providers" && method === "GET")
    return reply({
      providers: [
        ...sample.catalog.providers,
        { id: "mock", models: { test: { max_context_tokens: 4096 } } },
      ],
      default: { chat: "mock" },
    });
  if (path === "/find/file" && method === "GET")
    return reply(
      ["fixture.txt"].filter((p) => p.includes(url.searchParams.get("query"))),
    );
  if (path === "/skill" && method === "GET")
    return reply([...skills.values()].filter((s) => s.enabled));
  if (path === "/agent" && method === "GET")
    return reply([{ name: "mock", mode: "primary" }]);
  if (path === "/log" && method === "POST") return reply(true);
  if (path === "/server/reload" && method === "POST")
    return reply({
      results: Object.fromEntries(
        (body.types || ["skills"]).map((t) => [
          t,
          { success: 1, failed: 0, errors: [] },
        ]),
      ),
    });
  if (path === "/instance/dispose" && method === "POST") {
    emit(scope, "server.instance.disposed", { directory });
    for (const stream of scope.streams) stream.end();
    scopes.delete(JSON.stringify([directory, workspace]));
    return reply(true);
  }
  if (resource === "mcp") {
    if (!id && method === "GET")
      return reply({
        ...Object.fromEntries(scope.mcp),
        "plugin:aaw:session": {
          status: activation.connected ? "connected" : "pending",
          scope: "dynamic",
          activation,
        },
      });
    if (
      id === "plugin:aaw:session" &&
      method === "POST" &&
      action === "connect"
    ) {
      if (
        !scope.sessions.size &&
        (activation.created !== 1 || activation.removed !== 1)
      )
        return reply(false, 409);
      activation.connected++;
      return reply(true);
    }
    if (!id && method === "POST") {
      const name = body.name || body.mcpId;
      const isExist = scope.mcp.has(name);
      scope.mcp.set(name, { status: "disabled" });
      return reply({
        success: true,
        name,
        mcpId: body.mcpId || name,
        config: body.config || {},
        isExist,
      });
    }
    if (id && method === "DELETE")
      return reply({ deleted: scope.mcp.delete(id) });
    if (
      scope.mcp.has(id) &&
      method === "POST" &&
      ["connect", "disconnect"].includes(action)
    ) {
      scope.mcp.set(id, {
        status: action === "connect" ? "connected" : "disabled",
      });
      return reply(true);
    }
    return reply(false, 404);
  }
  if (method === "GET" && path === "/event")
    return subscribe(scope.streams, response);
  if (method === "GET" && path === "/provider")
    return reply(sample.legacyProvider.message, sample.legacyProvider.status);
  if (method === "GET" && path === "/command")
    return reply([{ name: "echo", hints: ["内容"] }]);
  if (method === "GET" && path === "/permission") {
    for (const request of scope.permissions.values()) {
      if (request.permission === "Bash") record({ pendingBash: request.id });
    }
    return reply([...scope.permissions.values()]);
  }
  if (method === "GET" && path === "/question")
    return reply([...scope.questions.values()]);
  if (method === "GET" && path === "/session/status")
    return reply(
      Object.fromEntries([...scope.sessions].map(([id, s]) => [id, s.status])),
    );
  if (method === "GET" && path === "/session")
    return reply(
      [...scope.sessions.values()]
        .map((s) => s.info)
        .filter((s) => !s.parentID || url.searchParams.get("roots") !== "true")
        .slice(0, Number(url.searchParams.get("limit") || 1000)),
    );
  if (method === "POST" && path === "/session") {
    if (body.title?.startsWith("AAW-MCP-")) {
      if (
        body.permission_mode !== "default" ||
        scope.sessions.size ||
        workspace ||
        body.workspaceID
      )
        return reply(false, 409);
      const info = create(scope, body);
      activation.created++;
      temporary = info.id;
      return reply(info);
    }
    if (body.workspaceID && workspaces.get(body.workspaceID)?.cwd !== directory)
      return reply(false, 404);
    return reply(create(scope, body));
  }

  if (
    method === "POST" &&
    (resource === "permission" || resource === "question")
  ) {
    const pending =
      resource === "permission" ? scope.permissions : scope.questions;
    const item = pending.get(id);
    if (!item) return reply(false, 404);
    const session = scope.sessions.get(item.sessionID);
    if (
      resource === "permission" &&
      (action !== "reply" || !["once", "always", "reject"].includes(body.reply))
    )
      return reply(false, 400);
    if (
      resource === "question" &&
      !(
        action === "reject" ||
        (action === "reply" && Array.isArray(body.answers))
      )
    )
      return reply(false, 400);
    pending.delete(id);
    emit(scope, resource + (action === "reject" ? ".rejected" : ".replied"), {
      sessionID: item.sessionID,
      requestID: id,
      ...body,
    });
    if (session.checkTools) {
      session.checkTools = false;
      record({ permissionOnce: body.reply === "once" });
      if (body.reply === "once") {
        try {
          await checkDesktopTools(scope, session);
        } catch {
          record({ tools: false });
        }
      }
      finish(scope, session);
    } else if (item.permission === "Bash")
      finish(scope, session, body.reply === "reject" ? "已拒绝" : "已确认");
    else if (resource === "permission" && body.reply !== "reject")
      ask(scope, session, "question");
    else
      finish(
        scope,
        session,
        action === "reject" || body.reply === "reject" ? "已拒绝" : "已确认",
      );
    return reply(true);
  }
  const session = scope.sessions.get(id);
  if (resource !== "session" || !session) return reply(false, 404);
  if (method === "GET" && !action) return reply(session.info);
  if (method === "PATCH" && !action) {
    Object.assign(session.info, body);
    emit(scope, "session.updated", { sessionID: id, info: session.info });
    return reply(session.info);
  }
  if (method === "DELETE" && !action) {
    if (id === temporary) {
      activation.removed++;
      activation.messages += session.messages.length;
    }
    scope.sessions.delete(id);
    emit(scope, "session.deleted", { sessionID: id, info: session.info });
    return reply(true);
  }
  if (method === "GET" && action === "children")
    return reply(
      [...scope.sessions.values()]
        .map((s) => s.info)
        .filter((s) => s.parentID === id),
    );
  if (method === "POST" && action === "summarize") {
    emit(scope, "session.compacted", { sessionID: id });
    return reply(true);
  }
  if (method === "POST" && action === "revert") {
    session.info.revert = body;
    emit(scope, "session.reverted", { sessionID: id, ...body });
    return reply(session.info);
  }
  if (method === "POST" && action === "fork")
    return reply(create(scope, body, session));
  if (method === "GET" && action === "context")
    return reply({
      session_id: id,
      token_budget: { used: 42, available: 4096 },
    });
  if (method === "GET" && action === "message") {
    const before = url.searchParams.get("before");
    const limit = Number(
      url.searchParams.get("limit") ?? session.messages.length,
    );
    if (!Number.isSafeInteger(limit) || limit < 0) return reply(false, 400);
    const end =
      before === null
        ? session.messages.length
        : session.messages.findIndex((m) => m.info.id === before);
    // 真实服务对未知的 before 返回 200 空页，不返回 400。
    const start = Math.max(0, end - limit);
    const data = end > 0 ? session.messages.slice(start, end) : [];
    return reply({
      data,
      cursor: {
        previous: data.length && start > 0 ? data[0].info.id : null,
        next:
          data.length && end < session.messages.length
            ? data.at(-1).info.id
            : null,
      },
    });
  }
  if (method === "POST" && action === "abort") {
    for (const pending of [scope.permissions, scope.questions])
      for (const [key, item] of pending)
        if (item.sessionID === id) pending.delete(key);
    status(scope, session, "idle");
    return reply(true);
  }
  if (
    method === "POST" &&
    (action === "prompt_async" || action === "command")
  ) {
    if (session.status.type !== "idle") return reply(false, 409);
    if (!scope.streams.size) return reply(false, 412);
    const messageID = body.messageID || "msg_" + randomUUID();
    if (session.messages.some((m) => m.info.id === messageID))
      return reply(false, 409);
    const parts =
      action === "command"
        ? [{ type: "text", text: body.arguments || "" }]
        : body.parts;
    if (!Array.isArray(parts) || !parts.length) return reply(false, 400);
    const text = parts[0].text;
    if (text === "[reject]") return reply(false, 403);
    session.userID = messageID;
    const info = {
      id: messageID,
      sessionID: id,
      role: "user",
      time: { created: Date.now() },
    };
    session.messages.push({
      info,
      parts: parts.map((p, i) => ({
        ...p,
        id: "user_" + i,
        messageID,
        sessionID: id,
      })),
    });
    // 第二轮的多目录样本只保留心跳和已完成历史，验证不取消、不重发也能恢复。
    if (
      log &&
      isServe &&
      session.info.workspaceID !== "default" &&
      text === "隔离回归 2"
    ) {
      finish({ ...scope, streams: new Set() }, session);
      record({ silentReply: true });
      return reply(
        {
          session_id: id,
          message_id: messageID,
          prompt_id: randomUUID(),
          status: "started",
          workspace_id: "",
        },
        202,
      );
    }
    status(scope, session, "busy");
    emit(scope, "message.updated", { sessionID: id, info });
    if (action === "command") return reply(finish(scope, session, text));
    if (log && isServe && text === "隔离回归 3") {
      record({
        gatewayHint:
          body.system?.includes("mcp__plugin_aaw_session__list") === true,
        connected: activation.connected,
      });
      session.checkTools = true;
      askBash(scope, session);
    } else if (log && isServe && text === "隔离 Bash 审批") {
      askBash(scope, session);
    } else if (text === "[approval]") ask(scope, session, "permission");
    else if (text === "[disconnect]" || text === "[drop-accept]") {
      for (const stream of scope.streams) stream.end();
      scope.streams.clear();
      finish(scope, session, "断流后完成", true);
      if (text === "[drop-accept]") return response.destroy();
    } else if (text === "[error]") {
      emit(scope, "session.error", {
        sessionID: id,
        error: { name: "UnknownError", message: "模拟错误" },
      });
      status(scope, session, "idle");
    } else if (text === "[delay]") {
      setTimeout(() => {
        if (session.userID === messageID && session.status.type === "busy")
          finish(scope, session);
      }, 300);
    } else if (text !== "[hold]") finish(scope, session);
    if (session.info.workspaceID !== "default")
      return reply(
        {
          session_id: id,
          message_id: messageID,
          prompt_id: randomUUID(),
          status: "started",
          workspace_id: "",
        },
        202,
      );
    return reply(null, 204);
  }
  return reply(false, 404);
}

const server = createServer((request, response) => {
  serve(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
});
if (isServe) {
  console.log("CodeAgent SDK 启动中");
  console.log(
    JSON.stringify({ type: "codeagent.server.starting", pid: process.pid }),
  );
}
server.listen(0, "127.0.0.1", () => {
  const origin = "http://127.0.0.1:" + server.address().port;
  if (isServe) {
    record({ ready: true });
    console.log(
      JSON.stringify({
        type: "codeagent.server.ready",
        base_url: origin,
        auth: {
          scheme: "bearer",
          token: values["invalid-token"]
            ? randomBytes(32).toString("hex")
            : token,
        },
        pid: process.pid,
        version,
      }),
    );
    return;
  }
  const baseUrl = origin + prefix;
  const payload = { baseUrl, configDir, pid: process.pid, token, version };
  const staging = manifest + ".tmp";
  writeFileSync(staging, JSON.stringify(payload), { mode: 0o600, flag: "wx" });
  renameSync(staging, manifest);
  record({ ready: true });
});
