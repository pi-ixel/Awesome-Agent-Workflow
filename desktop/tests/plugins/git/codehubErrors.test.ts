import { expect, it } from "vitest";
import { createCodehubCli } from "../../../src/plugins/git/codehub/cli.ts";
import { CodehubError } from "../../../src/plugins/git/codehub/errors.ts";
import type { CodehubRunResult } from "../../../src/plugins/host/types.ts";

function client(result: Partial<CodehubRunResult> | Error) {
  return createCodehubCli({
    authStatus: () =>
      Promise.resolve({ configured: false, masked: null, source: null }),
    run: () => {
      if (result instanceof Error) return Promise.reject(result);
      return Promise.resolve({
        ok: false,
        code: 1,
        stdout: "",
        stderr: "",
        durationMs: 1,
        ...result,
      });
    },
  });
}

it.each([
  ["missing", { failure: "missing" }],
  ["launch", { failure: "spawn", stderr: "access denied" }],
  ["timeout", { failure: "timeout" }],
  ["timeout", { stderr: "connect ETIMEDOUT" }],
  ["network", { stderr: "getaddrinfo ENOTFOUND host.invalid" }],
  ["network", new Error("request #401: ECONNREFUSED")],
  ["version", { stderr: "unknown option '--personal'" }],
  ["version", { stderr: "不支持的参数 --format" }],
  ["auth", { code: 401 }],
  ["auth", { stdout: '{"code":401}' }],
  ["auth", { stderr: "session expired, please run 'codehub-cli auth login'" }],
  ["auth", { stderr: "Please run 'codehub-cli auth login'." }],
  ["auth", { ok: true, stdout: '{"error":{"code":"SESSION_EXPIRED"}}' }],
  ["auth", { stderr: "会话已过期" }],
  [
    "auth",
    { ok: true, stdout: '{"success":false,"error":{"code":"TOKEN_EXPIRED"}}' },
  ],
  ["auth", { ok: true, stdout: '{"message":"登录已失效","success":false}' }],
  ["permission", { ok: true, stdout: '{"statusCode":403}' }],
  ["permission", { stderr: "HTTP 403 Forbidden" }],
  ["unknown", { stderr: "其他错误" }],
] as const)("将 CLI 失败映射为 %s", async (kind, result) => {
  const request = client(result).user();
  await expect(request).rejects.toBeInstanceOf(CodehubError);
  await expect(request).rejects.toMatchObject({ kind });
});

it("不把凭证、项目地址或命令原文显示在错误中", async () => {
  const detail = "Bearer sample-secret https://private.invalid";
  for (const result of [
    new Error(detail),
    { stderr: detail },
    { ok: true, stdout: JSON.stringify({ success: false, message: detail }) },
  ]) {
    await expect(client(result).user()).rejects.toMatchObject({
      kind: "unknown",
      message: new CodehubError("unknown").message,
    });
  }
});

it("成功结果中的用户名和警告文本不参与故障判定", async () => {
  const cli = client({
    ok: true,
    stderr: "timeout",
    stdout: '{"username":"forbidden"}',
  });
  await expect(cli.user()).resolves.toMatchObject({ username: "forbidden" });
});

it("批注读取区分空列表与缺失的响应正文", async () => {
  const empty = client({ ok: true, stdout: '{"discussions":[]}' });
  await expect(empty.threads("team/repo", 7)).resolves.toEqual([]);
  const missing = client({ ok: true, stdout: "" });
  await expect(missing.threads("team/repo", 7)).rejects.toThrow("JSON");
});
