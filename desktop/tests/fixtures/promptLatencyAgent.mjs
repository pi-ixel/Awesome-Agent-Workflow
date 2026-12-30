import {
  appendFileSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const sessions = new Map();
for await (const line of createInterface({ input: process.stdin })) {
  const receivedAt = Date.now();
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  switch (method) {
    case "initialize":
      result = {
        protocolVersion: 1,
        agentInfo: { name: "prompt-latency" },
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
        },
      };
      break;
    case "session/new": {
      const sessionId = randomUUID();
      sessions.set(sessionId, {
        cwd: params.cwd,
        browser: params.mcpServers.some(
          (s) => s.type === "http" && s.name.startsWith("aaw-browser-"),
        ),
      });
      result = { sessionId };
      break;
    }
    case "session/prompt": {
      const { cwd, browser } = sessions.get(params.sessionId);
      // 回执落在工作区外，避免测试本身改变本轮 Git 差异。
      appendFileSync(
        fileURLToPath(new URL("./prompt-receipts.jsonl", import.meta.url)),
        JSON.stringify({
          receivedAt,
          browser,
          sessionId: params.sessionId,
          prompt: params.prompt,
        }) + "\n",
      );
      const match = params.prompt
        .find((block) => block.type === "text")
        ?.text.match(
          /^发送延迟测试 Enter (aaw-latency-test-[a-f0-9-]{36}\.txt)$/,
        );
      if (
        match &&
        readFileSync(join(cwd, match[1]), "utf8") === "我发送前刚改的内容"
      ) {
        const sid = params.sessionId;
        const toolCallId = randomUUID();
        const parent = randomUUID();
        const output = "Agent 本轮修改";
        const directory = join(
          fileURLToPath(new URL(".", import.meta.url)),
          "agent-fixture",
          ".cac",
          "projects",
          cwd.replace(/[^\p{L}\p{N}]/gu, "-"),
        );
        mkdirSync(directory, { recursive: true });
        const file = join(directory, sid + ".jsonl");
        const originalFile = readFileSync(join(cwd, match[1]), "utf8");
        const rows = [
          { type: "system", subtype: "init", cwd, sessionId: sid },
          {
            type: "user",
            isUserPrompt: true,
            uuid: parent,
            promptId: parent,
            message: { content: match[0] },
          },
          {
            type: "assistant",
            parentUuid: parent,
            message: {
              content: [
                {
                  type: "tool_use",
                  name: "Write",
                  id: toolCallId,
                  input: { file_path: match[1], content: output },
                },
              ],
            },
          },
          {
            type: "user",
            message: {
              content: [
                {
                  type: "tool_result",
                  tool_use_id: toolCallId,
                  is_error: false,
                },
              ],
            },
            toolUseResult: { type: "update", originalFile },
          },
        ];
        writeFileSync(join(cwd, match[1]), output);
        appendFileSync(
          file,
          rows.map((row) => JSON.stringify(row) + "\n").join(""),
        );
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: "tool_call",
                toolCallId,
                title: "Write",
                kind: "edit",
                status: "completed",
                locations: [{ path: join(cwd, match[1]) }],
              },
            },
          }) + "\n",
        );
      }
      result = { stopReason: "end_turn" };
      break;
    }
    case "session/load": {
      const receipts = join(params.cwd, "..", "recovery-receipts.jsonl");
      const first = !existsSync(receipts);
      appendFileSync(
        receipts,
        JSON.stringify({ method, sessionId: params.sessionId }) + "\n",
      );
      const scenario = readFileSync(
        join(params.cwd, "..", "recovery-scenario"),
        "utf8",
      );
      if (first) {
        const error =
          scenario === "absent"
            ? {
                code: -32602,
                message: "Session not found",
                data: { code: "SESSION_NOT_FOUND" },
              }
            : { code: -32603, message: "Temporary backend error" };
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id, error }) + "\n",
        );
        continue;
      }
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "user_message_chunk",
              content: { type: "text", text: "从 Agent 原始历史恢复的消息" },
            },
          },
        }) + "\n",
      );
      result = {};
      break;
    }
    case "session/list":
      result = { sessions: [] };
      break;
    case "session/close":
      sessions.delete(params.sessionId);
      result = {};
      break;
  }
  const response = result
    ? { result }
    : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n",
  );
}
