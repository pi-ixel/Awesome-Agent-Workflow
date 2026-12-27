import type { Context } from "cordis";
import { expect, it, vi } from "vitest";
import type {} from "../../../src/plugins/project/service.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";

vi.mock(import("../../../src/plugins/festival/index.ts"), async (load) => ({
  ...(await load()),
  // Cordis 会读这一项，模拟的模块里得有它。
  Config: undefined,
  apply: () => {
    throw new Error("素材坏了");
  },
}));

it("节日装扮装不上，应用照常启动，输入框是平常的样子", async () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  let ctx!: Context;
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (context) => {
      ctx = context;
    },
  );
  try {
    await runtime.ready;
    expect(ctx.project.conversation.costume.getState().worn).toBeNull();
    expect(ctx.taskBoard).toBeDefined();
    expect(report).toHaveBeenCalledWith("节日装扮没有装上", expect.any(Error));
  } finally {
    await runtime.shutdown();
    report.mockRestore();
  }
});
