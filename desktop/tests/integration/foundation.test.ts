import { Context } from "cordis";
import { expect, it, vi } from "vitest";
import { desktopSettingsKey } from "../../src/plugins/configuration/config.ts";
import { installDesktopFoundation } from "../../src/bootstrap/foundation.ts";
import * as workbenchPlugin from "../../src/plugins/workbench/index.ts";
import * as agentsPlugin from "../../src/plugins/agents/index.ts";
import * as acpConnectionPlugin from "../../src/plugins/acpConnection/index.ts";
import * as agentRuntimePlugin from "../../src/plugins/agentRuntime/index.ts";

it("设置经 Cordis 写回原存储键，独立诊断可读取主题，卸载后释放注册", async () => {
  const context = new Context();
  const diagnosticWindow = new Context();
  try {
    window.localStorage.setItem(
      desktopSettingsKey,
      JSON.stringify({
        theme: "warm",
        language: "en-US",
        foreignField: { kept: true },
      }),
    );
    const { configuration } = await installDesktopFoundation(context);
    const { diagnostics } = await installDesktopFoundation(diagnosticWindow);
    await context.plugin(acpConnectionPlugin);
    await context.plugin(agentRuntimePlugin);
    vi.spyOn(context.acpConnection, "createTransport").mockImplementation(() => {
      throw new Error("Unexpected Agent launch");
    });
    await context.plugin(agentsPlugin);
    await context.plugin(workbenchPlugin);
    const { appearance } = context.workbench;
    expect(appearance.getSnapshot().language).toBe("zh-CN");
    expect(diagnostics.startupTheme()).toBe("warm");
    expect(diagnosticWindow.agentRuntime).toBeUndefined();
    expect(diagnosticWindow.codeagentSdk).toBeUndefined();
    expect(diagnosticWindow.acpRuntime).toBeUndefined();
    expect(diagnosticWindow.workbench).toBeUndefined();
    expect(diagnosticWindow.documents).toBeUndefined();
    expect(diagnosticWindow.git).toBeUndefined();
    expect(diagnosticWindow.terminal).toBeUndefined();
    expect(diagnosticWindow.workflow).toBeUndefined();
    expect(diagnosticWindow.skills).toBeUndefined();
    expect(diagnosticWindow.account).toBeUndefined();
    expect(diagnosticWindow.updates).toBeUndefined();
    expect(() => configuration.register(desktopSettingsKey)).toThrow(
      "无法注册",
    );

    context.agents.executableConfiguration("chrys")!.setValue("D:/agent.exe");
    appearance.setTheme("dark");
    expect(diagnostics.startupTheme()).toBe("dark");
    expect(configuration.read(desktopSettingsKey)).toMatchObject({
      theme: "dark",
      language: "en-US",
      codeagentRuntime: "acp",
      agentSettings: { chrys: { executablePath: "D:/agent.exe" } },
      foreignField: { kept: true },
    });

    const scope = configuration.register("test.preferences");
    const observed = vi.fn();
    const unsubscribe = scope.subscribe(observed);
    scope.update({ visible: true });
    expect(observed).toHaveBeenCalledWith({ visible: true });
    unsubscribe();
    scope.update({ visible: false });
    expect(observed).toHaveBeenCalledTimes(1);
    await context.fiber.dispose();
    expect(() => scope.update({ visible: true })).toThrow("已释放");
    expect(window.localStorage.getItem("test.preferences")).toBe(
      '{"visible":false}',
    );
  } finally {
    await context.fiber.dispose();
    await diagnosticWindow.fiber.dispose();
    window.localStorage.clear();
  }
});
