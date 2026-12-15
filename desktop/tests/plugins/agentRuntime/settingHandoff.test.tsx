import "../../helpers/workbenchOwner.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AgentsSettingsSection } from "../../../src/plugins/agents/ui/AgentsSettings.tsx";
import { createAgentSwitchProgress } from "../../../src/plugins/agents/ui/agentSwitchProgress.ts";
import {
  draftScopeKey,
  readDraft,
  writeDraft,
} from "../../../src/plugins/project/composer/draftStore.ts";
import { mutableProjectForeground } from "../../helpers/foreground.ts";
import { mergedReply, sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

it("#737 从设置确认切换同一旧会话，SDK 续聊后切回 ACP 可见新回复和未发送草稿", async () => {
  const { runtime, request, emitSdk } = startSdkRuntime("acp");
  const sessionID = "same-session";
  const path = "D:/settings-handoff";
  const first = "旧回复";
  const next = "刚刚在 SDK 中增加的回复";
  const prompts: string[] = [];
  try {
    const { agents, project } = await runtime.ready;
    const { sessions } = project;
    const progress = createAgentSwitchProgress(sessions, agents);
    const loads = vi.fn();
    vi.spyOn(agents, "testConnection").mockResolvedValue({
      ok: true,
      message: "通过",
      stderr: "",
    });
    vi.spyOn(agents, "openTransport").mockImplementation(() => {
      const peer = standardAcpPeer();
      const say = (text: string, sessionUpdate = "agent_message_chunk") =>
        peer.update(
          { sessionUpdate, content: { type: "text", text } },
          sessionID,
        );
      peer.handlers.set("session/prompt", () => {
        prompts.push("acp");
        say(first);
        return { stopReason: "end_turn" };
      });
      peer.handlers.set("session/load", (frame) => {
        loads(frame.params?.sessionId);
        say("旧问题", "user_message_chunk");
        say(first);
        if (prompts.includes("sdk")) {
          say("继续", "user_message_chunk");
          say(next);
        }
        return {};
      });
      return Promise.resolve(peer.client);
    });
    const original = request.getMockImplementation()!;
    request.mockImplementation((method, params) => {
      if (method === "session.messages") {
        const firstUser = {
          info: { sessionID, id: "user", role: "user" },
          parts: [{ id: "p", type: "text", text: "旧问题" }],
        };
        return Promise.resolve(
          params.before
            ? sdkMessagePage([firstUser], null, "user")
            : sdkMessagePage([mergedReply(sessionID, "ans", first)], "ans"),
        );
      }
      if (method === "session.promptAsync") {
        prompts.push("sdk");
        emitSdk("session.status", { sessionID, status: { type: "busy" } });
        emitSdk("message.part.updated", {
          sessionID,
          part: { id: "p-next", messageID: "next", type: "text", text: next },
        });
        emitSdk("session.status", { sessionID, status: { type: "idle" } });
        return Promise.resolve();
      }
      return original(method, params);
    });
    project.projects.registerProject(path);
    await sessions.openSession(path, { forceNew: true });
    const state = () => mutableProjectForeground(project).session.getState();
    const scope = draftScopeKey(
      path,
      sessionID,
      sessions.catalog.getState().agentKey!,
    );
    const replies = () =>
      state().items.flatMap((item) =>
        item.kind === "assistant" ? [item.text] : [],
      );
    expect(state().sendPrompt("旧问题")).toBe(true);
    await vi.waitFor(() => expect(replies()).toEqual([first]));
    expect(writeDraft(scope, "未发送内容")).toBe(true);
    const ui = render(
      <AgentsSettingsSection
        agents={agents}
        workspace={project.projects.workspace}
        switchAgent={progress.start}
      />,
    );
    const select = async (mode: "SDK" | "ACP") => {
      const row = within(screen.getByLabelText("agent-CodeAgent · " + mode));
      const button = row.getByRole("button", { name: /CodeAgent.*内置/ });
      await userEvent.click(button);
      await userEvent.click(
        await screen.findByRole("button", { name: "确认切换" }),
      );
      await waitFor(() =>
        expect(progress.store.getState().current?.status).toBe("success"),
      );
      expect(button).toHaveAttribute("aria-pressed", "true");
      expect(state().activeSessionId).toBe(sessionID);
      expect(readDraft(scope)).toBe("未发送内容");
    };
    await select("SDK");
    expect(replies()).toEqual([first]);
    expect(
      state().items.some(
        (item) => item.kind === "user" && item.text === "旧问题",
      ),
    ).toBe(true);
    expect(
      request.mock.calls.filter(([name]) => name === "session.messages"),
    ).toHaveLength(2);
    act(() => {
      expect(state().sendPrompt("继续")).toBe(true);
    });
    await waitFor(() => expect(replies()).toEqual([first, next]));
    await select("ACP");
    expect(replies()).toEqual([first, next]);
    expect(prompts).toEqual(["acp", "sdk"]);
    expect(loads.mock.calls).toEqual([[sessionID]]);
    expect(
      request.mock.calls
        .filter(([name]) => name === "session.promptAsync")
        .map(([, params]) => params.sessionID),
    ).toEqual([sessionID]);
    ui.unmount();
  } finally {
    await runtime.shutdown();
    vi.restoreAllMocks();
    localStorage.clear();
  }
}, 30_000);
