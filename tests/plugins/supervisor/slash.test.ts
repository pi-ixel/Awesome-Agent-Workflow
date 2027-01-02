/** 「/」菜单里的工作流：交给 Supervisor 安排，不在它自己的会话里跑。 */
import { createStore } from "zustand/vanilla";
import { expect, it, vi } from "vitest";
import { createSlashExtension } from "../../../src/plugins/supervisor/workflows/slash.ts";
import { home } from "./harness.ts";

type Base = Parameters<typeof createSlashExtension>[0];

it("选中工作流发出的话，连同指定的工作流一起说给这段对话", async () => {
  const start = vi.fn();
  const entries = createStore(() => [
    { id: "workflow:w:e", label: "评审改动", description: "", submit: start },
    { id: "skill", label: "技能", description: "" },
  ]);
  const say = vi.fn(() => Promise.resolve({} as never));
  const { extension, dispose } = createSlashExtension(
    { slashEntries: entries, slashGroup: "工作流入口" } as unknown as Base,
    { say, threadOf: (id) => (id === "s-1" ? "main" : undefined) },
  );
  const [workflow, skill] = extension.slashEntries.getState();
  expect(skill).toBe(entries.getState()[1]);
  const session = { workspacePath: home, agentKey: "a", sessionId: "s-1" };
  await workflow!.submit!({ session, text: "登录页" });
  expect(start).not.toHaveBeenCalled();
  expect(say).toHaveBeenCalledWith(
    "main",
    expect.objectContaining({ visible: "用工作流「评审改动」：登录页" }),
  );
  await expect(
    workflow!.submit!({
      session: { ...session, sessionId: "s-other" },
      text: "登录页",
    }),
  ).rejects.toThrow("还没有准备好");
  dispose();
});
