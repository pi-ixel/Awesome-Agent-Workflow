import { expect, it } from "vitest";
import type { Context } from "cordis";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import { installDesktopWorkbench } from "../../../src/bootstrap/installDesktopWorkbench.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";

it("轨迹入口跟随当前项目的实际 Agent 会话，支持使用本地 Agent 的 SSH 项目", async () => {
  type Source = ReturnType<
    NonNullable<ProjectService["sessions"]["foregroundSessionSource"]>
  >;
  let foreground: Source;
  let root!: Context;
  const runtime = createTestDesktopRuntime(
    {
      attachPreloading: () => () => {},
      close: () => Promise.resolve(),
      foregroundSessionSource: (path) =>
        foreground?.workspacePath === path ? foreground : undefined,
    },
    undefined,
    async (context) => {
      root = context;
      await installDesktopWorkbench(context);
    },
  );
  try {
    await runtime.ready;
    const panel = root.workbench
      .getSnapshot()
      .panels.find((p) => p.id === "trace");
    expect(panel?.launcher?.label).toBe("轨迹");
    const availability = panel!.launcher!.availability!;
    const workspacePath = "ssh://test/project";
    expect(availability.available(workspacePath)).toBe(false);
    foreground = {
      workspacePath,
      cwd: "D:/agent-session",
      sessionId: "sid",
      agentKey: "configured-agent",
      agentId: "icode",
    };
    expect(availability.available(workspacePath)).toBe(false);
    foreground = { ...foreground, agentId: "chrys" };
    expect(availability.available(workspacePath)).toBe(true);
    foreground = { ...foreground, agentId: "codeagent" };
    expect(availability.available(workspacePath)).toBe(true);
    expect(availability.available("D:/another-project")).toBe(false);
  } finally {
    await runtime.shutdown();
  }
});
