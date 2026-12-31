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

const issue = {
  path: "src/a.ts",
  line: 3,
  side: "new",
  body: "请检查。",
} as const;

it("查询或新建 Issue 成功且无诊断信息时允许空白输出，用户查询仍需 JSON", async () => {
  for (const stdout of ["", "  \r\n", '{"discussions":[]}']) {
    const cli = client({ ok: true, code: 0, stdout });
    await expect(cli.threads("team/repo", 7)).resolves.toEqual([]);
  }
  const blank = client({ ok: true, code: 0 });
  await expect(
    blank.createReview("team/repo", 7, issue, "open"),
  ).resolves.toBeUndefined();
  await expect(blank.user()).rejects.toThrow("JSON");
  await expect(client({}).threads("team/repo", 7)).rejects.toMatchObject({
    kind: "unknown",
  });
  const expired = client({ ok: true, code: 0, stderr: "session expired" });
  await expect(expired.threads("team/repo", 7)).rejects.toMatchObject({
    kind: "auth",
  });
});

it.each(["data", "result"])(
  "新建 Issue 时即使退出码为零也要识别 %s 中的权限错误",
  async (key) => {
    const cli = client({
      ok: true,
      code: 0,
      stdout: JSON.stringify({
        [key]: { success: false, error: { code: 403 } },
      }),
    });
    await expect(
      cli.createReview("team/repo", 7, issue, "open"),
    ).rejects.toMatchObject({ kind: "permission" });
  },
);

it.each([
  '{"code":403,"data":null}',
  '{"data":{"error":{"code":403},"discussions":null}}',
  '{"success":false,"message":"权限不足","items":null}',
  '{"data":{"result":{"success":false,"error":{"code":403}}}}',
])("讨论列表为空时仍报告权限问题 %s", async (stdout) => {
  const cli = client({ ok: true, code: 0, stdout });
  await expect(cli.threads("team/repo", 7)).rejects.toMatchObject({
    kind: "permission",
  });
});

it.each(["null", "{}", "[]", '{"data":{"items":null,"total":0}}'])(
  "空响应 %s 伴随明确的权限错误时，查询和创建均失败",
  async (stdout) => {
    const cli = client({
      ok: true,
      code: 0,
      stdout,
      stderr: "HTTP 403 Forbidden",
    });
    await expect(cli.threads("team/repo", 7)).rejects.toMatchObject({
      kind: "permission",
    });
    await expect(
      cli.createReview("team/repo", 7, issue, "open"),
    ).rejects.toMatchObject({ kind: "permission" });
  },
);

it("创建时逐层检查响应状态，忽略 Issue 正文中的错误关键词", async () => {
  const response = (result: unknown) =>
    client({
      ok: true,
      code: 0,
      stdout: JSON.stringify({ data: { result } }),
    }).createReview("team/repo", 7, issue, "open");
  await expect(
    response({ success: false, error: { code: 403 } }),
  ).rejects.toMatchObject({ kind: "permission" });
  await expect(
    response({ id: 7, body: "HTTP 403 Forbidden" }),
  ).resolves.toBeUndefined();
});

it.each([
  "not JSON",
  '{"discussions":"bad"}',
  '{"total":1,"discussions":null}',
])("讨论列表格式异常时仍抛错 %s", async (stdout) => {
  const cli = client({ ok: true, code: 0, stdout });
  await expect(cli.threads("team/repo", 7)).rejects.toThrow(/JSON|列表格式/);
});
