import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentSwitchPanel } from "../../../src/plugins/agents/ui/AgentSwitchPanel.tsx";
import { createAgentSwitchProgress } from "../../../src/plugins/agents/ui/agentSwitchProgress.ts";
import type { AgentsService } from "../../../src/plugins/agents/service.ts";
import { activateRuntimeStore } from "../../../src/plugins/project/sessions/runtimeStore.ts";
import type { SessionRuntime } from "../../../src/plugins/project/conversation/SessionRuntime.ts";
import { onDraftSelected } from "../../../src/plugins/project/composer/runtimeDraft.ts";

const storage = vi.hoisted(() => ({
  available: () => true,
  request: vi.fn(),
  flush: vi.fn(),
  configurationError: () => "",
  conversationError: () => "",
  adoptConversationDraft: vi.fn(),
}));
vi.mock("../../../src/plugins/project/lifecycle/persistence.ts", () => ({
  managedProjectStorage: () => storage,
}));

const source = {
  adapter: { id: "codeagent", runtimeStores: ["acp", "sdk"] },
  workspacePath: "D:/docs",
} as unknown as SessionRuntime;

describe("运行方式切换时选择草稿", () => {
  it.each(["current", "target", "cancel"] as const)(
    "选择 %s 后只在提交成功时更新草稿",
    async (choice) => {
      vi.clearAllMocks();
      const conflict = {
        kind: "conflict",
        token: "only-this-revision",
        current: { text: { a: "尚未发送的 ACP 文字" }, images: {} },
        target: {
          text: { a: "来自 SDK" },
          images: { a: [{ name: "配图.png" }] },
        },
      };
      storage.request.mockResolvedValueOnce(conflict);
      if (choice !== "cancel")
        storage.request.mockResolvedValueOnce(
          choice === "target"
            ? { kind: "selected", draft: conflict.target, undo: "previous" }
            : { kind: "ready" },
        );
      const afterCommit: Array<() => void> = [];
      const flushImages = vi.fn(async () => {});
      const update = vi.fn();
      const unsubscribe = onDraftSelected(update);
      const agents = {
        selectedId: "codeagent",
        resolve: () => ({ displayName: "CodeAgent" }),
      } as unknown as Pick<AgentsService, "selectedId" | "resolve">;
      const controller = createAgentSwitchProgress(
        {
          async switchAgent(_agent, _report, runtime) {
            const undo = await activateRuntimeStore(
              source,
              "one",
              "sdk",
              false,
              {
                chooseDraft: runtime!.chooseDraft,
                checkCurrent: vi.fn(),
                flushImages,
                afterCommit,
              },
            );
            expect(undo).toBe(choice === "target" ? "previous" : undefined);
            expect(update).not.toHaveBeenCalled();
            expect(storage.adoptConversationDraft).not.toHaveBeenCalled();
            afterCommit.forEach((f) => f());
          },
        },
        agents,
      );
      render(<AgentSwitchPanel controller={controller} />);
      let switching!: Promise<void | string>;
      act(() => {
        switching = controller
          .start("codeagent", undefined, { runtimeId: "sdk", commit: vi.fn() })
          .catch((e: Error) => e.message);
      });
      expect(
        await screen.findByRole("dialog", { name: "选择要继续编辑的草稿" }),
      ).toBeVisible();
      expect(screen.getByText("尚未发送的 ACP 文字")).toBeVisible();
      expect(screen.getByText(/来自 SDK.*配图.png/)).toBeVisible();
      const label =
        choice === "cancel"
          ? "取消切换"
          : choice === "current"
            ? "使用 ACP 草稿"
            : "使用 SDK 草稿";
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: label }));
        const result = await switching;
        if (choice === "cancel") expect(result).toMatch(/已取消/);
        else expect(result).toBeUndefined();
      });
      const count = choice === "cancel" ? 1 : 2;
      expect(storage.request).toHaveBeenCalledTimes(count);
      expect(storage.flush).toHaveBeenCalledTimes(count);
      expect(flushImages).toHaveBeenCalledTimes(count);
      if (choice !== "cancel")
        expect(storage.request).toHaveBeenLastCalledWith(
          "session_runtime_activate",
          expect.objectContaining({
            decision: { token: conflict.token, useTarget: choice === "target" },
          }),
        );
      if (choice === "target") {
        expect(storage.adoptConversationDraft).toHaveBeenCalledWith(
          conflict.target.text,
        );
        expect(update).toHaveBeenCalledWith(conflict.target);
      } else expect(update).not.toHaveBeenCalled();
      expect(screen.queryByText(/配图.png/)).toBeNull();
      unsubscribe();
    },
  );
});

it("#748 · SDK 草稿转正后切回 ACP，立即建会话不认领上一次的草稿，仍保护真正的草稿", async () => {
  vi.clearAllMocks();
  const created: boolean[] = [];
  storage.request.mockImplementation(
    (_cmd: string, args: { created: boolean; sessionId: string | null }) => {
      created.push(args.created);
      if (args.created && args.sessionId === "direct")
        throw new Error("草稿已关联另一条会话");
      return Promise.resolve({ kind: "ready" });
    },
  );
  const sdk = {
    ...source,
    session: { runtimeId: "sdk" },
  } as unknown as SessionRuntime;
  await activateRuntimeStore(sdk, null);
  await activateRuntimeStore(sdk, "first", "sdk", true);
  const acp = {
    ...source,
    session: { runtimeId: "acp" },
  } as unknown as SessionRuntime;
  await activateRuntimeStore(acp, "direct", "acp", true);
  await activateRuntimeStore(acp, null);
  await activateRuntimeStore(acp, "second", "acp", true);
  expect(created).toEqual([false, true, false, false, true]);
  storage.request.mockReset();
});
