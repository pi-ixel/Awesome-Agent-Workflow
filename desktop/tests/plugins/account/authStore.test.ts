/**
 * stores/authStore 测试：SSO 登录轮询编排（成功 / 失败 / 非法契约 /
 * 唤起登录窗 / 用户关窗静默取消 / 校验重试 / 宿主超时 / 取消代次）、手动身份登录
 * （用户名 + 工号，内部按工号固定 UUID）、持久化与坏数据回落、退出语义。
 *
 * authConfig 统一 mock 为空（未对接构建）：SSO 端点与登录页都走自验通道
 * （localStorage key）布置，保持「未配置」分支可测。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 构建期内置配置置空：让「未配置」与自验通道分支在本测试文件可控
vi.mock("../../../src/plugins/account/sso/authConfig.ts", () => ({
  SSO_ENDPOINT: "",
  SSO_LOGIN_URL: "",
}));

import { Logger } from "../../../src/shared/logging/logger.ts";
import type { SsoLoginPollWire } from "../../../src/plugins/host/types.ts";
import { createDemoHost } from "../../../src/plugins/host/adapters/host.ts";
import {
  SSO_HOST_TIMEOUT_MS,
  SSO_TIMEOUT_SECS,
} from "../../../src/plugins/account/config.ts";
import {
  getDevUuidFor,
  isSsoConfigured,
  parsePersistedAuth,
  resolveSsoEndpoint,
  resolveSsoLoginUrl,
  createAccount,
} from "../../../src/plugins/account/identity/account.ts";
import { accountToolLibraryOwner } from "../../../src/plugins/account/service.ts";

import { webviewStorage } from "../../../src/plugins/host/storage/storage.ts";

const demoHost = createDemoHost();
let account: ReturnType<typeof createAccount>;
const storageKey = "aaw-desktop.auth.v1";
const devIdsKey = "aaw-desktop.auth.dev-ids.v1";
const ssoDevEndpointKey = "aaw-desktop.auth.sso-dev-endpoint.v1";
const ssoDevLoginUrlKey = "aaw-desktop.auth.sso-dev-login-url.v1";

/** 布置自验通道：网关端点 + 登录页（两者都生效才可发起登录）。 */
function enableDevSso(): void {
  window.localStorage.setItem(ssoDevEndpointKey, "https://sso.internal/auth");
  window.localStorage.setItem(
    ssoDevLoginUrlKey,
    "https://login.internal/login1",
  );
}

/** 一次「已带 cookie 调过网关」的轮询结果。 */
function fetchedWire(status: number, body: string): SsoLoginPollWire {
  return { windowClosed: false, fetched: { status, body } };
}

beforeEach(() => {
  window.localStorage.clear();
  demoHost.reset();
  account = createAccount(demoHost, webviewStorage);
});

afterEach(() => account.dispose());

describe("启动时刷新 W3 资料", () => {
  async function restoreLegacyAccount(storage = webviewStorage) {
    await account.dispose();
    enableDevSso();
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        version: 1,
        user: {
          id: "previous-w3-account",
          name: "上次显示名",
          displayName: "上次显示名",
          employeeId: "00123456",
          source: "sso",
          loggedInAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    );
    account = createAccount(demoHost, storage);
  }

  it("只静默校验一次，切换已验证的账号并保持工具库目录", async () => {
    await restoreLegacyAccount();
    const open = vi.spyOn(demoHost, "ssoOpenLogin");
    const poll = vi.spyOn(demoHost, "ssoPollLogin");
    try {
      demoHost.scriptSsoLoginPoll([
        {
          windowClosed: false,
          fetched: {
            status: 200,
            body: '{"uid":"new-w3-account","displayNameCN":"新显示名","employeeNumber":"00234567"}',
            verifiedSubject: "new-w3-account",
          },
        },
      ]);
      await expect(account.refreshSsoProfile()).resolves.toMatchObject({
        id: "new-w3-account",
        displayName: "新显示名",
      });
      await account.refreshSsoProfile();
      expect(open).toHaveBeenCalledExactlyOnceWith(
        "https://login.internal/login1",
        expect.any(String),
        true,
      );
      expect(poll).toHaveBeenCalledOnce();
      expect(account.state.getState().profileCheckedAt).toBeTypeOf("number");
      expect(accountToolLibraryOwner(account.state.getState())).toBe(
        "previous-w3-account",
      );
      expect(
        parsePersistedAuth(localStorage.getItem(storageKey)),
      ).toMatchObject({
        user: { id: "new-w3-account" },
        toolLibraryOwner: "previous-w3-account",
      });
    } finally {
      open.mockRestore();
      poll.mockRestore();
    }
  });

  it("过期会话沿用旧姓名，工具库指针保存失败后下次启动重试", async () => {
    await restoreLegacyAccount({
      ...webviewStorage,
      setItem(key, value) {
        if (key === storageKey) throw new Error("只读目录");
        webviewStorage.setItem(key, value);
      },
    });
    demoHost.scriptSsoLoginPoll([fetchedWire(401, "{}")]);
    await expect(account.refreshSsoProfile()).resolves.toBeUndefined();
    expect(account.state.getState()).toMatchObject({
      currentUser: { id: "previous-w3-account", displayName: "上次显示名" },
      ssoError: null,
      toolLibrarySaveFailed: true,
    });
    expect(account.state.getState().profileCheckedAt).toBeUndefined();
    expect(
      parsePersistedAuth(localStorage.getItem(storageKey)).toolLibraryOwner,
    ).toBeUndefined();
    await account.dispose();
    account = createAccount(demoHost, webviewStorage);
    await vi.waitFor(() =>
      expect(
        parsePersistedAuth(localStorage.getItem(storageKey)).toolLibraryOwner,
      ).toBe("previous-w3-account"),
    );
    expect(account.state.getState().toolLibrarySaveFailed).toBeUndefined();
  });

  it("启动刷新传输失败时保留原身份，诊断可关联本轮网关且不记录异常正文", async () => {
    await restoreLegacyAccount();
    await account.dispose();
    const log = vi.fn(() => undefined);
    account = createAccount(
      demoHost,
      webviewStorage,
      undefined,
      new Logger({ log }, "auth"),
    );
    const poll = vi
      .spyOn(demoHost, "ssoPollLogin")
      .mockRejectedValueOnce(new Error("private-network-error"));
    try {
      await account.refreshSsoProfile();
      expect(account.state.getState().currentUser?.id).toBe(
        "previous-w3-account",
      );
      const records = JSON.stringify(log.mock.calls);
      expect(records).toContain(poll.mock.calls[0]![1]);
      expect(records).toContain("profile_refresh");
      expect(records).not.toContain("private-network-error");
    } finally {
      poll.mockRestore();
    }
  });

  it("退出后关闭尚在创建的后台登录窗口", async () => {
    await restoreLegacyAccount();
    let finishOpening!: () => void;
    const opening = new Promise<void>((resolve) => {
      finishOpening = resolve;
    });
    const open = vi.spyOn(demoHost, "ssoOpenLogin").mockReturnValue(opening);
    const close = vi.spyOn(demoHost, "ssoCloseLogin");
    const poll = vi.spyOn(demoHost, "ssoPollLogin");
    try {
      const refresh = account.refreshSsoProfile();
      const id = open.mock.calls[0]![1];
      await account.logout();
      await refresh;
      expect(close).toHaveBeenCalledExactlyOnceWith(id);
      finishOpening();
      await vi.waitFor(() => expect(close).toHaveBeenNthCalledWith(2, id));
      expect(poll).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
      close.mockRestore();
      poll.mockRestore();
    }
  });

  it("迁移登记尚在写入时退出，旧身份不能被重新写回", async () => {
    let finish!: () => void;
    const writing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const confirmedWrite = vi.fn(async (key: string, value: string) => {
      await writing;
      webviewStorage.setItem(key, value);
    });
    await restoreLegacyAccount({
      ...webviewStorage,
      setConfigurationItem: confirmedWrite,
      managed: {
        ...webviewStorage.managed!,
        available: () => true,
        flushConfiguration: () => writing,
      },
    });
    await account.logout({ websiteDataCleared: true });
    finish();
    await writing;
    expect(confirmedWrite).not.toHaveBeenCalled();
    expect(parsePersistedAuth(localStorage.getItem(storageKey))).toEqual({
      user: null,
      toolLibraryOwner: "previous-w3-account",
    });
  });
});

describe("SSO 端点解析", () => {
  it("内置端点为空且无自验通道：未配置；写入自验通道后生效", () => {
    expect(resolveSsoEndpoint(webviewStorage)).toBe("");
    expect(isSsoConfigured(webviewStorage)).toBe(false);
    window.localStorage.setItem(ssoDevEndpointKey, "https://sso.internal/auth");
    expect(resolveSsoEndpoint(webviewStorage)).toBe(
      "https://sso.internal/auth",
    );
    expect(isSsoConfigured(webviewStorage)).toBe(true);
  });

  it("登录页地址解析：与端点平行的自验通道独立生效", () => {
    expect(resolveSsoLoginUrl(webviewStorage)).toBe("");
    window.localStorage.setItem(
      ssoDevLoginUrlKey,
      "https://login.internal/login1",
    );
    expect(resolveSsoLoginUrl(webviewStorage)).toBe(
      "https://login.internal/login1",
    );
  });
});

describe("SSO 登录", () => {
  it("端点未配置：直接报错，不发起请求", async () => {
    const ok = await account.loginWithSso();
    expect(ok).toBe(false);
    expect(account.state.getState().ssoError).toContain("未配置");
    expect(account.state.getState().ssoPending).toBe(false);
  });

  it("端点已配置但登录页未配置：报错且不开窗", async () => {
    window.localStorage.setItem(ssoDevEndpointKey, "https://sso.internal/auth");
    const openSpy = vi.spyOn(demoHost, "ssoOpenLogin");
    const ok = await account.loginWithSso();
    expect(ok).toBe(false);
    expect(account.state.getState().ssoError).toContain("登录页");
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("2xx + 合法契约：写入当前用户（source=sso）并持久化；首询即成功不唤起登录窗", async () => {
    enableDevSso();
    demoHost.scriptSsoLoginPoll([
      fetchedWire(
        200,
        JSON.stringify({
          userId: "sso-1",
          name: "张三",
          employeeId: "100001",
          email: "z@example.com",
          department: "平台部",
        }),
      ),
    ]);
    const openSpy = vi.spyOn(demoHost, "ssoOpenLogin");
    const ok = await account.loginWithSso();
    expect(ok).toBe(true);
    const user = account.state.getState().currentUser;
    expect(user).toMatchObject({
      id: "sso-1",
      name: "张三",
      employeeId: "100001",
      source: "sso",
    });
    const persisted = parsePersistedAuth(
      window.localStorage.getItem(storageKey),
    );
    expect(persisted.user?.id).toBe("sso-1");
    expect(account.state.getState().ssoError).toBeNull();
    // 隐藏窗开了 1 次（静默探测）；首询即拿到 200，无需唤起第二次
    expect(openSpy).toHaveBeenCalledTimes(1);
    openSpy.mockRestore();
  });

  it("用原生已校验的 W3 主体作为当前账号 ID", async () => {
    enableDevSso();
    demoHost.scriptSsoLoginPoll([
      {
        windowClosed: false,
        fetched: {
          status: 200,
          body: '{"data":{"uid":"w3-user","userId":"legacy-alias","givenName":"张三"}}',
          verifiedSubject: "w3-user",
        },
      },
    ]);
    await expect(account.loginWithSso()).resolves.toBe(true);
    expect(account.state.getState().currentUser).toMatchObject({
      id: "w3-user",
      name: "张三",
    });
  });

  it("cookie 未落地 → 唤起登录窗 → 落地后成功（轮询间隔由假时钟推进）", async () => {
    vi.useFakeTimers();
    try {
      enableDevSso();
      demoHost.scriptSsoLoginPoll([
        { windowClosed: false, fetched: null },
        fetchedWire(
          200,
          JSON.stringify({ uid: "a00012345", givenName: "张三" }),
        ),
      ]);
      const openSpy = vi.spyOn(demoHost, "ssoOpenLogin");
      const pending = account.loginWithSso();
      await vi.advanceTimersByTimeAsync(2_000); // 越过一个轮询间隔
      expect(await pending).toBe(true);
      expect(account.state.getState().currentUser).toMatchObject({
        id: "a00012345",
        name: "张三",
      });
      // 第 1 次开隐藏窗 + 第 2 次唤起显示
      expect(openSpy).toHaveBeenCalledTimes(2);
      openSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("用户关闭登录窗：静默取消（无 ssoError），身份不落地", async () => {
    enableDevSso();
    demoHost.scriptSsoLoginPoll([{ windowClosed: true, fetched: null }]);
    const ok = await account.loginWithSso();
    expect(ok).toBe(false);
    expect(account.state.getState().ssoPending).toBe(false);
    expect(account.state.getState().ssoError).toBeNull();
    expect(account.state.getState().currentUser).toBeNull();
  });

  it("旧 Cookie 触发交互登录，反复 401 或网关故障时仍保留窗口直到成功", async () => {
    vi.useFakeTimers();
    try {
      enableDevSso();
      demoHost.scriptSsoLoginPoll([
        fetchedWire(401, ""),
        fetchedWire(401, ""),
        fetchedWire(401, ""),
        fetchedWire(500, ""),
        new Error("network down"),
        fetchedWire(200, '{"uid":"sso-user","givenName":"张三"}'),
      ]);
      const open = vi.spyOn(demoHost, "ssoOpenLogin");
      const close = vi.spyOn(demoHost, "ssoCloseLogin");
      const pending = account.loginWithSso();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(open).toHaveBeenCalledTimes(2);
      expect(close).not.toHaveBeenCalled();
      expect(account.state.getState().ssoPending).toBe(true);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await pending).toBe(true);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("轮询 IPC 无响应时结束等待，迟到的成功不会影响重试", async () => {
    vi.useFakeTimers();
    try {
      enableDevSso();
      let resolvePoll!: (wire: SsoLoginPollWire) => void;
      vi.spyOn(demoHost, "ssoPollLogin").mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePoll = resolve;
        }),
      );
      const first = account.loginWithSso();
      await vi.advanceTimersByTimeAsync(SSO_HOST_TIMEOUT_MS);
      await expect(first).resolves.toBe(false);
      expect(account.state.getState().ssoPending).toBe(false);
      expect(account.state.getState().ssoError).toContain("超时");
      demoHost.scriptSsoLoginPoll([fetchedWire(200, '{"uid":"retry"}')]);
      const second = account.loginWithSso();
      resolvePoll(fetchedWire(200, '{"uid":"late"}'));
      await expect(second).resolves.toBe(true);
      expect(account.state.getState().currentUser?.id).toBe("retry");
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("交互登录记录校验变化，超时报告最新状态，日志不泄露响应", async () => {
    vi.useFakeTimers();
    try {
      enableDevSso();
      await account.dispose();
      const log = vi.fn(() => undefined);
      account = createAccount(
        demoHost,
        webviewStorage,
        undefined,
        new Logger({ log }, "auth"),
      );
      vi.spyOn(demoHost, "ssoPollLogin")
        .mockResolvedValueOnce(fetchedWire(401, "private-response"))
        .mockResolvedValueOnce(fetchedWire(200, "<html>private-page</html>"))
        .mockRejectedValueOnce(new Error("private-error"))
        .mockResolvedValueOnce(fetchedWire(401, "private-response"))
        .mockResolvedValue({ windowClosed: false, fetched: null });
      const login = account.loginWithSso();
      await vi.advanceTimersByTimeAsync(45_000);
      const progress = JSON.stringify(log.mock.calls);
      expect(progress).toContain("http_401");
      expect(progress).toContain("invalid_identity");
      expect(progress).toContain("poll_failed");
      expect(progress).toContain("no_gateway_cookies");
      expect(progress).toContain("attemptId");
      await vi.advanceTimersByTimeAsync(SSO_TIMEOUT_SECS * 1_000 - 45_000);
      await expect(login).resolves.toBe(false);
      expect(account.state.getState().ssoError).toContain(
        "未读取到网关 Cookie",
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain("private-");
      expect(log.mock.calls.length).toBeLessThan(20);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("交互校验一直失败时到总期限才关窗，并显示最近一次错误", async () => {
    vi.useFakeTimers();
    try {
      enableDevSso();
      vi.spyOn(demoHost, "ssoPollLogin").mockResolvedValue(
        fetchedWire(401, ""),
      );
      const login = account.loginWithSso();
      await vi.advanceTimersByTimeAsync(SSO_TIMEOUT_SECS * 1_000);
      await expect(login).resolves.toBe(false);
      expect(account.state.getState().ssoPending).toBe(false);
      expect(account.state.getState().ssoError).toContain("HTTP 401");
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("非 401 的非 2xx：立即按失败展示，不轮询重试", async () => {
    enableDevSso();
    demoHost.scriptSsoLoginPoll([fetchedWire(500, '{"message":"boom"}')]);
    const ok = await account.loginWithSso();
    expect(ok).toBe(false);
    expect(account.state.getState().ssoError).toContain("HTTP 500");
    expect(account.state.getState().ssoError).toContain("boom");
    expect(account.state.getState().currentUser).toBeNull();
  });

  it("2xx 但契约不合法：解析错误折进 ssoError，不落半截身份", async () => {
    enableDevSso();
    demoHost.scriptSsoLoginPoll([
      fetchedWire(200, JSON.stringify({ code: 0, message: "ok" })),
    ]);
    const ok = await account.loginWithSso();
    expect(ok).toBe(false);
    expect(account.state.getState().ssoError).toContain(
      "无法从 SSO 响应中解析",
    );
    expect(account.state.getState().currentUser).toBeNull();
  });

  it("传输失败（宿主报错）：原因进 ssoError", async () => {
    enableDevSso();
    demoHost.scriptSsoLoginPoll([new Error("network down")]);
    const ok = await account.loginWithSso();
    expect(ok).toBe(false);
    expect(account.state.getState().ssoError).toContain("network down");
  });

  it("取消后晚到的成功响应按代次丢弃，且取消会关登录窗", async () => {
    enableDevSso();
    let resolvePoll!: (wire: SsoLoginPollWire) => void;
    const deferred = new Promise<SsoLoginPollWire>((resolve) => {
      resolvePoll = resolve;
    });
    const pollSpy = vi
      .spyOn(demoHost, "ssoPollLogin")
      .mockReturnValueOnce(deferred);
    const closeSpy = vi
      .spyOn(demoHost, "ssoCloseLogin")
      .mockResolvedValue(undefined);

    const pending = account.loginWithSso();
    expect(account.state.getState().ssoPending).toBe(true);
    account.cancelSsoLogin();
    expect(account.state.getState().ssoPending).toBe(false);

    resolvePoll(fetchedWire(200, JSON.stringify({ userId: "late-1" })));
    expect(await pending).toBe(false);
    expect(account.state.getState().currentUser).toBeNull();
    // 取消即关窗（晚到结果丢弃路径还会再补一次关窗，幂等无害）
    expect(closeSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    pollSpy.mockRestore();
    closeSpy.mockRestore();
  });
});

describe("手动身份登录", () => {
  it("用户名 + 工号即可登录：唯一 ID 为内部按工号分配的固定 UUID", () => {
    const user = account.loginAsDev({
      name: "张三",
      employeeId: "100001",
    });
    expect(user).toMatchObject({
      id: getDevUuidFor("100001", webviewStorage),
      name: "张三",
      employeeId: "100001",
      email: null,
      source: "dev",
    });
    const persisted = parsePersistedAuth(
      window.localStorage.getItem(storageKey),
    );
    expect(persisted.user?.source).toBe("dev");
  });

  it("同一工号永远同一个内部 ID；不同工号互不相同", async () => {
    const first = account.loginAsDev({
      name: "张三",
      employeeId: "100001",
    });
    await account.logout();
    const again = account.loginAsDev({
      name: "张三",
      employeeId: "100001",
    });
    expect(again.id).toBe(first.id);

    const other = account.loginAsDev({
      name: "李四",
      employeeId: "200002",
    });
    expect(other.id).not.toBe(first.id);
    // 映射落盘：key 里有两条
    const map = JSON.parse(
      window.localStorage.getItem(devIdsKey) ?? "{}",
    ) as Record<string, string>;
    expect(Object.keys(map).sort()).toEqual(["100001", "200002"]);
  });

  it("用户名 / 工号为空：抛错且不写状态", () => {
    expect(() => account.loginAsDev({ name: "  ", employeeId: "1" })).toThrow(
      /请填写用户名和工号/,
    );
    expect(() => account.loginAsDev({ name: "张三", employeeId: "" })).toThrow(
      /请填写用户名和工号/,
    );
    expect(account.state.getState().currentUser).toBeNull();
  });

  it("getDevUuidFor：同一工号多次读取稳定；坏值自动重建", () => {
    const first = getDevUuidFor("100001", webviewStorage);
    expect(getDevUuidFor("100001", webviewStorage)).toBe(first);
    window.localStorage.setItem(devIdsKey, JSON.stringify({ "100001": "bad" }));
    const rebuilt = getDevUuidFor("100001", webviewStorage);
    expect(rebuilt).not.toBe("bad");
    expect(getDevUuidFor("100001", webviewStorage)).toBe(rebuilt);
  });
});

describe("持久化与恢复", () => {
  it("清理 W3 失败时保留当前账号并允许重试", async () => {
    enableDevSso();
    account.loginAsDev({ name: "张三", employeeId: "100001" });
    const clear = vi
      .spyOn(demoHost, "ssoClearCookies")
      .mockRejectedValueOnce(new Error("清理失败"));
    await expect(account.logout()).rejects.toThrow("清理失败");
    expect(account.state.getState().currentUser?.employeeId).toBe("100001");
    await account.logout();
    expect(account.state.getState().currentUser).toBeNull();
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it("浏览器注销同一个企业账号后清除本地身份", async () => {
    await account.dispose();
    enableDevSso();
    let signOut!: (subject: string) => void;
    const unlisten = vi.fn();
    const clear = vi.fn().mockResolvedValue(undefined);
    account = createAccount(
      {
        ...demoHost,
        ssoClearCookies: clear,
        listenForW3SignOut(receive) {
          signOut = receive;
          return Promise.resolve(unlisten);
        },
      },
      webviewStorage,
    );
    demoHost.scriptSsoLoginPoll([
      fetchedWire(200, '{"uid":"enterprise-user"}'),
    ]);
    await expect(account.loginWithSso()).resolves.toBe(true);
    signOut("another-user");
    expect(account.state.getState().currentUser?.id).toBe("enterprise-user");
    signOut("enterprise-user");
    await vi.waitFor(() =>
      expect(account.state.getState().currentUser).toBeNull(),
    );
    expect(parsePersistedAuth(window.localStorage.getItem(storageKey))).toEqual(
      {
        user: null,
        toolLibraryOwner: "enterprise-user",
      },
    );
    expect(clear).not.toHaveBeenCalled();
    await account.dispose();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("退出登录：身份清空，内部 ID 映射保留", async () => {
    account.loginAsDev({ name: "张三", employeeId: "100001" });
    const uuid = getDevUuidFor("100001", webviewStorage);

    await account.logout();
    expect(account.state.getState().currentUser).toBeNull();
    const persisted = parsePersistedAuth(
      window.localStorage.getItem(storageKey),
    );
    expect(persisted.user).toBeNull();
    expect(getDevUuidFor("100001", webviewStorage)).toBe(uuid);
  });

  it("坏持久化数据：整体回落未登录；旧格式多余字段被忽略", () => {
    for (const raw of [
      "not json",
      JSON.stringify({ version: 1, user: { id: 42 } }),
      JSON.stringify(null),
    ]) {
      expect(parsePersistedAuth(raw).user).toBeNull();
    }
    expect(parsePersistedAuth(null).user).toBeNull();
    // 旧持久化（含已废弃的 ssoEndpoint 字段）：user 部分照常解析
    expect(
      parsePersistedAuth(
        JSON.stringify({
          version: 1,
          ssoEndpoint: "https://old.example.com",
          user: {
            id: "i",
            name: "张三",
            employeeId: "1",
            source: "dev",
            loggedInAt: "x",
          },
        }),
      ).user,
    ).toMatchObject({ id: "i", email: null });
  });

  it("身份字段缺关键项：该用户记录被丢弃（email 等可选项允许缺失）", () => {
    expect(
      parsePersistedAuth(
        JSON.stringify({
          version: 1,
          user: { name: "张三", source: "dev", loggedInAt: "x" },
        }),
      ).user,
    ).toBeNull();
  });
});
