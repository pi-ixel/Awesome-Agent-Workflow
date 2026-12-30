import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultICodePath as defaultChrysPath } from "../../../src/plugins/agents/enhancements/icode/legacyConfiguration.ts";
import { LogSink } from "../../../src/plugins/diagnostics/capture/logSink.ts";
import { createConfigurationScope } from "../../../src/plugins/configuration/storage/records.ts";
import { webviewStorage } from "../../../src/plugins/host/storage/storage.ts";
import { bindWorkbenchAppearance, createWorkbenchAppearance } from "../../../src/plugins/workbench/appearance/appearance.ts";
const storageKey = "aaw-desktop.settings.v1";
const logs = new LogSink();
function loadAppearance() {
  return createWorkbenchAppearance(
    createConfigurationScope(webviewStorage, storageKey),
  );
}
function readPersisted(): unknown {
  const raw = window.localStorage.getItem(storageKey);
  return raw === null ? null : (JSON.parse(raw) as unknown);
}
let appearance: ReturnType<typeof loadAppearance>;

describe("Agent configuration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    logs.clear();
    appearance = loadAppearance();
    appearance.reset();
  });

  it("界面字号：取整夹取 12–20 并持久化；非法持久化值重载后回落默认 14", () => {
    appearance.setUiFontSize(16.4);
    expect(appearance.getSnapshot().uiFontSize).toBe(16);
    expect((readPersisted() as { uiFontSize?: number }).uiFontSize).toBe(16);

    // 越界夹取
    appearance.setUiFontSize(99);
    expect(appearance.getSnapshot().uiFontSize).toBe(20);
    appearance.setUiFontSize(1);
    expect(appearance.getSnapshot().uiFontSize).toBe(12);

    // 持久化里是非法值（字符串）→ 重载读回落默认 14
    appearance.setUiFontSize(15);
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        ...(readPersisted() as Record<string, unknown>),
        uiFontSize: "big",
      }),
    );
    expect(loadAppearance().getSnapshot().uiFontSize).toBe(14);
  });

  it("持久化为已下线的 en-US 预留项时，启动回落 zh-CN 并记日志", () => {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        chrysPath: defaultChrysPath,
        approvalMode: "ask",
        language: "en-US",
        skillsSourceDir: "",
      }),
    );
    const restored = createWorkbenchAppearance(
      createConfigurationScope(webviewStorage, storageKey),
      logs.createLogger("settings"),
    );
    expect(restored.getSnapshot().language).toBe("zh-CN");
    expect(
      logs
        .snapshot()
        .some(
          (entry) => entry.level === "warn" && entry.message.includes("en-US"),
        ),
    ).toBe(true);
  });

  it("主题选择持久化并在重载后读回（warm）", () => {
    appearance.setTheme("warm");
    expect(appearance.getSnapshot().theme).toBe("warm");
    expect(loadAppearance().getSnapshot().theme).toBe("warm");
  });

  it("玻璃默认关闭，独立于明暗主题持久化，旧值或非法值回落关闭", () => {
    expect(appearance.getSnapshot().glassEnabled).toBe(false);
    appearance.setGlassEnabled(true);
    appearance.setTheme("warm");
    expect(loadAppearance().getSnapshot()).toMatchObject({
      theme: "warm", glassEnabled: true,
    });
    appearance.setTheme("dark");
    expect(loadAppearance().getSnapshot().glassEnabled).toBe(true);
    appearance.reset();
    expect(loadAppearance().getSnapshot().glassEnabled).toBe(false);
    for (const glassEnabled of [undefined, "true", 1, null]) {
      window.localStorage.setItem(storageKey, JSON.stringify({ theme: "warm", glassEnabled }));
      expect(loadAppearance().getSnapshot().glassEnabled).toBe(false);
    }
  });

  it("主题动画延迟到下一帧时，使用最新玻璃和字号，解绑后不再回写", () => {
    const root = document.createElement("div");
    const callbacks: (() => void)[] = [];
    const doc = root.ownerDocument;
    const previous = Object.getOwnPropertyDescriptor(doc, "startViewTransition");
    Object.defineProperty(doc, "startViewTransition", {
      configurable: true,
      value: (apply: () => void) => {
        callbacks.push(apply);
        return { ready: Promise.resolve(), finished: Promise.resolve() };
      },
    });
    root.animate = vi.fn<typeof root.animate>();
    const stop = bindWorkbenchAppearance(root, appearance);
    try {
      appearance.setTheme("warm");
      appearance.setGlassEnabled(true);
      appearance.setUiFontSize(18);
      expect(callbacks).toHaveLength(1);
      callbacks[0]!();
      expect(root.classList.contains("theme-glass")).toBe(true);
      expect(root.style.getPropertyValue("--ui-font-size")).toBe("18px");
      appearance.setTheme("dark");
      stop();
      callbacks[1]!();
      expect(root.className).toBe("");
      expect(root.style.getPropertyValue("--ui-font-size")).toBe("");
    } finally {
      stop();
      if (previous) Object.defineProperty(doc, "startViewTransition", previous);
      else Reflect.deleteProperty(doc, "startViewTransition");
    }
  });

  it("玻璃原位切换不替换界面节点，退出绑定恢复原有根状态", () => {
    const root = document.createElement("div");
    root.classList.add("theme-glass");
    const field = document.createElement("textarea");
    field.value = "保留草稿";
    root.append(field);
    const stop = bindWorkbenchAppearance(root, appearance);
    expect(root.classList.contains("theme-glass")).toBe(false);
    appearance.setGlassEnabled(true);
    expect(root.classList.contains("theme-glass")).toBe(true);
    expect(root.firstChild).toBe(field);
    appearance.setGlassEnabled(false);
    stop();
    expect(root.classList.contains("theme-glass")).toBe(true);
    expect(field.value).toBe("保留草稿");
    appearance.setGlassEnabled(true);
    appearance.setGlassEnabled(false);
    expect(root.classList.contains("theme-glass")).toBe(true);
  });

  it("文件树默认靠右，显式选择靠左后持久化，旧版和非法配置回落到右侧", () => {
    window.localStorage.setItem(storageKey, JSON.stringify({ theme: "warm" }));
    const restored = loadAppearance();
    expect(restored.getSnapshot().fileTreePosition).toBe("right");
    restored.setFileTreePosition("left");
    expect(loadAppearance().getSnapshot().fileTreePosition).toBe("left");
    window.localStorage.setItem(storageKey, JSON.stringify({ fileTreePosition: "center" }));
    expect(loadAppearance().getSnapshot().fileTreePosition).toBe("right");
    restored.reset();
    expect(loadAppearance().getSnapshot().fileTreePosition).toBe("right");
  });

  it("持久化数据缺 theme 字段（旧版本）时回落默认暗夜", () => {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        chrysPath: defaultChrysPath,
        approvalMode: "ask",
        language: "zh-CN",
        skillsSourceDir: "",
      }),
    );
    expect(loadAppearance().getSnapshot().theme).toBe("dark");
  });
});
