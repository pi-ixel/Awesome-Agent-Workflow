import { expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { createDesktopRuntime } from "../../../src/bootstrap/bootstrap.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import { ModelTag } from "../../../src/plugins/project/conversation/ui/InputStatusBar.tsx";
import { createTestProjectWorkbench } from "../../helpers/projectWorkbench.tsx";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

it("shows the last confirmed model in a new conversation", async ({
  onTestFinished,
}) => {
  const previous = localStorage.getItem(desktopSettingsKey);
  localStorage.setItem(
    desktopSettingsKey,
    JSON.stringify({ activeAgentId: "native-opencode", approvalMode: "ask" }),
  );
  onTestFinished(() => {
    if (previous === null) localStorage.removeItem(desktopSettingsKey);
    else localStorage.setItem(desktopSettingsKey, previous);
  });
  let sequence = 0;
  const models = new Map<unknown, unknown>();
  const prompts: unknown[] = [];
  let available = true;
  const runtime = createDesktopRuntime(
    undefined,
    undefined,
    undefined,
    (context) => {
      vi.spyOn(context.agents, "openTransport").mockImplementation(() => {
        const peer = standardAcpPeer();
        peer.handlers.set("session/new", () => {
          const sessionId = "model-" + ++sequence;
          models.set(sessionId, "b");
          const availableModels = [{ modelId: "b", name: "Beta" }];
          if (available) availableModels.push({ modelId: "a", name: "Alpha" });
          return {
            sessionId,
            models: { currentModelId: "b", availableModels },
          };
        });
        peer.handlers.set("session/set_model", ({ params }) => {
          models.set(params?.sessionId, params?.modelId);
          return {};
        });
        peer.handlers.set("session/prompt", ({ params }) => {
          prompts.push(models.get(params?.sessionId));
          return { stopReason: "end_turn" };
        });
        return Promise.resolve(peer.client);
      });
    },
  );
  onTestFinished(() => runtime.shutdown());
  const { project } = await runtime.ready;
  const { session } = project.conversation.foreground;
  const open = async () => {
    expect(await project.sessions.startNewSession("/models")).toEqual({
      ok: true,
    });
    const { agentKey, activeSessionId } = session.getState();
    if (!agentKey || !activeSessionId) throw new Error("Missing session");
    return { workspacePath: "/models", agentKey, sessionId: activeSessionId };
  };
  const first = await open();
  expect(session.getState().currentModelId).toBe("b");
  project.conversation.switchModel(first, "a");
  expect(session.getState().pendingModelId).toBe("a");

  expect(project.conversation.send(first, "first")).toBe(true);
  await waitFor(() => expect(prompts).toEqual(["a"]));
  await waitFor(() => expect(session.getState().isAgentRunning).toBe(false));
  const second = await open();
  const fixture = createTestProjectWorkbench(project);
  onTestFinished(() => fixture.dispose());
  const view = render(<ModelTag />, { wrapper: fixture.Wrapper });
  expect(screen.getByRole("button", { name: "模型选择" })).toHaveTextContent(
    "Alpha",
  );
  view.unmount();
  expect(project.conversation.send(second, "next")).toBe(true);
  await waitFor(() => expect(prompts).toEqual(["a", "a"]));
  available = false;
  const third = await open();
  expect(project.conversation.send(third, "fallback")).toBe(true);
  await waitFor(() => expect(prompts).toEqual(["a", "a", "b"]));
});
