import { icodeSettings as bindICodeSettings } from "../../src/plugins/agents/enhancements/icode/settings.ts";
import { executableConfiguration } from "../../src/plugins/agents/enhancements/codeagent/settings.ts";
import { defaultICodePath as defaultChrysPath } from "../../src/plugins/agents/enhancements/icode/legacyConfiguration.ts";
/**
 * Agent 配置及各设置作用域测试：默认值、持久化读写、损坏数据回落、
 * 测试连接（内存宿主脚本化）与真实 setter 通路、chrys 路径自动探测。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { LogSink } from "../../src/plugins/diagnostics/capture/logSink.ts";
import { createTestAgentConfiguration } from "../helpers/agentConfiguration.ts";
import { createAgentConfiguration } from "../../src/plugins/agents/configuration/settings.ts";

import { createConfigurationScope } from "../../src/plugins/configuration/storage/records.ts";
import { webviewStorage } from "../../src/plugins/host/storage/storage.ts";
import { createWorkbenchAppearance } from "../../src/plugins/workbench/appearance/appearance.ts";
import { createTestProjectPreferences } from "../helpers/projectPreferences.tsx";
import { createTestSkills } from "../helpers/skills.tsx";

const demoHost = createDemoHost();
const logs = new LogSink();

function loadAppearance() {
  return createWorkbenchAppearance(
    createConfigurationScope(webviewStorage, storageKey),
  );
}

let agentConfiguration: ReturnType<typeof createTestAgentConfiguration>;
let appearance: ReturnType<typeof loadAppearance>;
let projectPreferences: ReturnType<typeof createTestProjectPreferences>;
let skills: ReturnType<typeof createTestSkills>;

function icodeSettings(state: object) {
  return bindICodeSettings(state, {
    commands: demoHost,
    signal: new AbortController().signal,
    createLogger: logs.createLogger,
  });
}

function withICode(state: ReturnType<typeof agentConfiguration.getState>) {
  return { ...state, ...icodeSettings(state) };
}

const storageKey = "aaw-desktop.settings.v1";

/** 测试用的具体 chrys 路径（默认值已改为空 + 启动探测，用例显式布置）。 */

function readPersisted(): unknown {
  const raw = window.localStorage.getItem(storageKey);
  return raw === null ? null : (JSON.parse(raw) as unknown);
}

describe("Agent configuration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    demoHost.reset();
    logs.clear();
    appearance = loadAppearance();
    appearance.reset();
    projectPreferences = createTestProjectPreferences(webviewStorage);
    projectPreferences.reset();
    skills = createTestSkills({ storage: webviewStorage });
    agentConfiguration = createTestAgentConfiguration(webviewStorage, demoHost);
    agentConfiguration.getState().resetToDefaults();
  });

  it("缺省状态为任务指定默认值（chrys 路径为空，待启动探测）", () => {
    const state = withICode(agentConfiguration.getState());
    // 默认不硬编码开发者本机路径：留空待探测，已有用户持久化值不受影响
    expect(defaultChrysPath).toBe("");
    expect(state.chrysPath).toBe(defaultChrysPath);
    expect(state.chrysPath).toBe("");
    expect(state.codeagentRuntime).toBe("acp");
    expect(projectPreferences.getState().approvalMode).toBe("ask");
    expect(appearance.getSnapshot().language).toBe("zh-CN");
    // 工具来源由用户选择，不能默认指向某位开发者的机器。
    expect(skills.source.getSnapshot()).toBe("");
    // 主题默认暗夜
    expect(appearance.getSnapshot().theme).toBe("dark");
    expect(projectPreferences.getState().messageStreamShowTodos).toBe(false);
  });

  it("设置变更即写入本地持久化", () => {
    withICode(agentConfiguration.getState()).setChrysPath("X:/tools/chrys.exe");
    projectPreferences.setApprovalMode("auto-allow");
    appearance.setLanguage("en-US");
    skills.setSourceDirectory("X:/repo/skills");
    appearance.setTheme("warm");
    projectPreferences.setAutoAnswerQuestions(true);
    projectPreferences.setChatWidth("wide");
    projectPreferences.setMessageStreamShowTodos(true);
    projectPreferences.setMessageStreamMode("conclusion");
    expect(readPersisted()).toEqual({
      codeagentRuntime: "acp",
      agentSettings: {
        chrys: { executablePath: "X:/tools/chrys.exe" },
        codeagent: { executablePath: "", sdkExecutablePath: "" },
        antigravity: { executablePath: "" },
        codex: { executablePath: "" },
      },
      approvalMode: "auto-allow",
      language: "en-US",
      skillsSourceDir: "X:/repo/skills",
      theme: "warm",
      glassEnabled: false,
      autoAnswerQuestions: true,
      chatWidth: "wide",
      uiFontSize: 14,
      fileTreePosition: "right",
      messageStreamShowTodos: true,
      messageStreamMode: "conclusion",
      interactionByAgent: {},
      sessionAutoArchiveEnabled: false,
      sessionAutoArchiveOlderThanDays: 30,
      agents: [],
      activeAgentId: "chrys",
    });
    expect(
      createTestProjectPreferences(webviewStorage).getState().messageStreamMode,
    ).toBe("conclusion");
  });

  it("接入偏好单独保存并立即生效，重启后保持选择", () => {
    const prior = readPersisted();
    if (!prior || typeof prior !== "object") throw new Error("未写入初始设置");
    agentConfiguration.getState().setCodeagentRuntime("sdk");
    expect(readPersisted()).toEqual({ ...prior, codeagentRuntime: "sdk" });
    expect(agentConfiguration.getState().codeagentRuntime).toBe("sdk");
    const next = createTestAgentConfiguration(webviewStorage, demoHost);
    expect(next.getState().codeagentRuntime).toBe("sdk");
    next.getState().resetToDefaults();
    expect(readPersisted()).toEqual(prior);
  });

  it("旧 CodeAgent 路径只继承一次，草稿跨重启保留，应用和清空互不影响", () => {
    const original = "D:/旧目录/codeagent.exe";
    const acp = "D:/新目录/codeagent.cmd";
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        agentSettings: { codeagent: { executablePath: original, custom: 1 } },
      }),
    );
    const context = {
      commands: demoHost,
      signal: new AbortController().signal,
    };
    let store = createTestAgentConfiguration(webviewStorage, demoHost);
    const row = (mode: "acp" | "sdk") =>
      executableConfiguration(store.getState(), context, mode);
    expect(row("sdk")).toMatchObject({
      value: original,
      appliedValue: original,
    });
    row("acp").setValue(acp);
    row("sdk").setValue("");
    store = createTestAgentConfiguration(webviewStorage, demoHost);
    expect(row("acp")).toMatchObject({ value: acp, appliedValue: original });
    expect(row("sdk")).toMatchObject({ value: "", appliedValue: original });
    row("acp").runtime!.save("acp");
    expect(row("sdk").appliedValue).toBe(original);
    row("sdk").runtime!.save("sdk");
    expect(readPersisted()).toMatchObject({
      codeagentRuntime: "sdk",
      agentSettings: {
        codeagent: { executablePath: acp, sdkExecutablePath: "", custom: 1 },
      },
    });
    store = createTestAgentConfiguration(webviewStorage, demoHost);
    expect(row("sdk")).toMatchObject({ value: "", appliedValue: "" });
    expect(row("acp")).toMatchObject({
      value: acp,
      appliedValue: acp,
      runtime: { value: "sdk" },
    });
    store.getState().resetToDefaults();
    expect(row("acp")).toMatchObject({
      value: "",
      appliedValue: "",
      runtime: { value: "acp" },
    });
  });

  it("连接切换后写盘失败仍使用新路径，诊断重试同时保存路径与运行方式", () => {
    let canSave = true;
    const scope = createConfigurationScope(
      {
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => {
          if (!canSave) throw new Error("存储空间不足");
          localStorage.setItem(key, value);
        },
      },
      storageKey,
    );
    const signal = new AbortController().signal;
    const { store } = createAgentConfiguration(
      scope,
      () => scope.read(),
      demoHost,
      signal,
      logs.createLogger,
    );
    const sdk = () =>
      executableConfiguration(
        store.getState(),
        { commands: demoHost, signal },
        "sdk",
      );
    sdk().setValue("sdk-new");
    canSave = false;
    sdk().runtime!.save("sdk");
    expect(sdk()).toMatchObject({
      appliedValue: "sdk-new",
      runtime: { value: "sdk" },
    });
    expect(readPersisted()).toMatchObject({ codeagentRuntime: "acp" });
    expect(scope.saveFailure?.message()).toContain("存储空间不足");
    canSave = true;
    scope.saveFailure?.retry();
    expect(scope.saveFailure?.message()).toBeUndefined();
    expect(readPersisted()).toMatchObject({
      codeagentRuntime: "sdk",
      agentSettings: { codeagent: { sdkExecutablePath: "sdk-new" } },
    });
    scope.dispose();
  });

  it("新格式的空路径优先于旧配置，保存后仍保留旧数据供回退", () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        activeAgentId: "native-opencode",
        chrysPath: "X:/legacy/icode.exe",
        agentSettings: {
          chrys: { executablePath: "" },
          "custom-a": { mode: "safe" },
        },
      }),
    );
    const fresh = createTestAgentConfiguration(webviewStorage, demoHost);
    expect(icodeSettings(fresh.getState()).chrysPath).toBe("");
    loadAppearance().setTheme("warm");
    expect(readPersisted()).toMatchObject({
      chrysPath: "X:/legacy/icode.exe",
      agentSettings: {
        chrys: { executablePath: "" },
        "custom-a": { mode: "safe" },
      },
    });
  });

  it("持久化数据在创建新实例时读回；已下线的 auto-reject 旧值迁移回 ask", () => {
    withICode(agentConfiguration.getState()).setChrysPath("X:/tools/chrys.exe");
    projectPreferences.setApprovalMode("auto-allow");
    // 直接写入旧持久化值模拟历史版本升级（setter 已无 auto-reject 可设）
    window.localStorage.setItem(
      "aaw-desktop.settings.v1",
      JSON.stringify({
        chrysPath: "X:/tools/chrys.exe",
        approvalMode: "auto-reject",
        language: "zh-CN",
        skillsSourceDir: "X:/repo/skills",
        theme: "dark",
        autoAnswerQuestions: false,
        chatWidth: "standard",
      }),
    );
    const freshStore = createTestAgentConfiguration(webviewStorage, demoHost);
    expect(icodeSettings(freshStore.getState()).chrysPath).toBe(
      "X:/tools/chrys.exe",
    );
    const restored = createTestProjectPreferences(webviewStorage).getState();
    expect(restored.approvalMode).toBe("ask");
    expect(restored.messageStreamShowTodos).toBe(false);
    expect(restored.messageStreamMode).toBe("process");
  });

  it("损坏或越界的持久化数据逐项回落默认", () => {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        chrysPath: 123,
        codeagentRuntime: "invalid",
        approvalMode: "yolo",
        language: "fr-FR",
        skillsSourceDir: "  ",
        theme: "sepia",
      }),
    );
    const freshStore = createTestAgentConfiguration(webviewStorage, demoHost);
    const state = withICode(freshStore.getState());
    const appearance = loadAppearance();
    expect(state.chrysPath).toBe(defaultChrysPath);
    expect(state.codeagentRuntime).toBe("acp");
    expect(
      createTestProjectPreferences(webviewStorage).getState().approvalMode,
    ).toBe("ask");
    expect(appearance.getSnapshot().language).toBe("zh-CN");
    expect(
      createTestSkills({ storage: webviewStorage }).source.getSnapshot(),
    ).toBe("");
    // 非法主题值（sepia）同样回落默认暗夜
    expect(appearance.getSnapshot().theme).toBe("dark");
  });
});
