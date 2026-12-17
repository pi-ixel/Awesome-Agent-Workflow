import "../../helpers/workbenchOwner.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AgentsSettingsSection } from "../../../src/plugins/agents/ui/AgentsSettings.tsx";
import { AgentSwitchPanel } from "../../../src/plugins/agents/ui/AgentSwitchPanel.tsx";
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

it.each(["空闲", "回复中", "等待时取消", "多目录旧会话", "多目录缺少会话缓存"])(
  "#737 从设置确认切换同一旧会话，SDK 续聊后切回 ACP 可见新回复和未发送草稿 · %s",
  async (stage) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { runtime, request, emitSdk, open, subscribe } = startSdkRuntime(
      "acp",
      true,
    );
    const sessionID = "same-session";
    const directory = "D:/settings-handoff";
    const related = stage.startsWith("多目录")
      ? ["E:/参考", "D:/workspace/lib"]
      : [];
    const busy = stage === "回复中" || stage === "等待时取消";
    const first = "旧回复";
    const next = "刚刚在 SDK 中增加的回复";
    const prompts: string[] = [];
    try {
      const { agents, project, agentRuntime } = await runtime.ready;
      const { sessions } = project;
      const path = project.projects.registerProject(
        directory,
        related.length
          ? { name: "多目录项目", relatedPaths: related }
          : undefined,
      );
      const progress = createAgentSwitchProgress(sessions, agents);
      const loads = vi.fn();
      const probe = vi.spyOn(agents, "probeRuntime");
      const prepare = vi.spyOn(agentRuntime.protocol, "prepareSwitch");
      const connect = open.getMockImplementation()!;
      const leaseForSwitch = vi.fn(connect);
      open.mockImplementation(async () => ({
        ...(await connect()),
        leaseForSwitch,
      }));
      const acp = vi.spyOn(agents, "openTransport").mockImplementation(() => {
        const peer = standardAcpPeer();
        if (related.length)
          peer.handlers.set("initialize", () => ({
            protocolVersion: 1,
            agentInfo: { name: "standard-local-peer" },
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: { additionalDirectories: {} },
            },
          }));
        const say = (text: string, sessionUpdate = "agent_message_chunk") =>
          peer.update(
            { sessionUpdate, content: { type: "text", text } },
            sessionID,
          );
        peer.handlers.set("session/prompt", async () => {
          prompts.push("acp");
          say(first);
          if (busy) await pending;
          return { stopReason: "end_turn" };
        });
        peer.handlers.set("session/load", (frame) => {
          loads(frame.params?.sessionId);
          if (related.length) {
            expect(frame.params?.cwd).toBe(directory);
            expect(frame.params?.additionalDirectories).toEqual(related);
          }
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
        if (method === "session.get")
          return Promise.resolve({
            id: params.sessionID,
            directory: params.directory,
            projectID: "default",
            workspaceID: related.length ? "ws_241" : "default",
            bindingPending: !!related.length,
          });
        if (method === "session.confirmBinding") return Promise.resolve(null);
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
      if (busy) await vi.waitFor(() => expect(prompts).toEqual(["acp"]));
      else await vi.waitFor(() => expect(replies()).toEqual([first]));
      expect(writeDraft(scope, "未发送内容")).toBe(true);
      if (stage === "多目录缺少会话缓存") {
        const keys = Object.keys(localStorage).filter((key) =>
          key.includes("session-projects/"),
        );
        expect(keys.length).toBeGreaterThan(0);
        for (const key of keys) localStorage.removeItem(key);
      }
      const ui = render(
        <AgentsSettingsSection
          agents={agents}
          workspace={project.projects.workspace}
          switchAgent={progress.start}
        />,
      );
      const panel =
        stage === "等待时取消"
          ? render(<AgentSwitchPanel controller={progress} />)
          : undefined;
      const select = async (mode: "SDK" | "ACP") => {
        prepare.mockClear();
        acp.mockClear();
        const row = within(screen.getByLabelText("agent-CodeAgent · " + mode));
        const button = row.getByRole("button", { name: /CodeAgent.*内置/ });
        await userEvent.click(button);
        expect(probe).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        expect(acp).not.toHaveBeenCalled();
        await userEvent.click(
          await screen.findByRole("button", { name: "确认切换" }),
        );
        if (mode === "SDK" && busy) {
          await waitFor(() =>
            expect(progress.store.getState().current?.steps.at(-1)?.stage).toBe(
              "idle",
            ),
          );
          expect(state().isAgentRunning).toBe(true);
          expect(
            request.mock.calls.some(
              ([method]) => method === "session.messages",
            ),
          ).toBe(false);
          if (panel) {
            await userEvent.click(
              screen.getByRole("button", { name: "取消切换" }),
            );
            await waitFor(() =>
              expect(progress.store.getState().current).toBeNull(),
            );
            expect(state().isAgentRunning).toBe(true);
            expect(state().operationsBlocked).toBe(false);
            expect(state().activeSessionId).toBe(sessionID);
            expect(readDraft(scope)).toBe("未发送内容");
            expect(button).toHaveAttribute("aria-pressed", "false");
            finish();
            await waitFor(() => expect(state().isAgentRunning).toBe(false));
            expect(prompts).toEqual(["acp"]);
            expect(
              request.mock.calls.some(([name]) => name === "session.get"),
            ).toBe(false);
            return;
          }
          finish();
        }
        await waitFor(() =>
          expect(progress.store.getState().current?.status).toBe("success"),
        );
        expect(button).toHaveAttribute("aria-pressed", "true");
        expect(probe).not.toHaveBeenCalled();
        expect(prepare).toHaveBeenCalledOnce();
        expect(acp).toHaveBeenCalledTimes(mode === "ACP" ? 1 : 0);
        expect(state().activeSessionId).toBe(sessionID);
        expect(readDraft(scope)).toBe("未发送内容");
      };
      await select("SDK");
      if (panel) {
        panel.unmount();
        ui.unmount();
        return;
      }
      expect(open).toHaveBeenCalledOnce();
      expect(leaseForSwitch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          directory,
          project: directory,
          roots: related,
          source: sessionID,
          operation: "session.get",
        }),
      );
      expect(subscribe).toHaveBeenCalledWith(
        directory,
        related.length ? "ws_241" : null,
        expect.any(Function),
      );
      const commits = request.mock.calls.filter(
        ([name]) => name === "session.confirmBinding",
      );
      expect(commits).toEqual(
        related.length
          ? [["session.confirmBinding", { directory, sessionID }]]
          : [],
      );
      expect(
        request.mock.calls.some(([method]) => method === "session.create"),
      ).toBe(false);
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
      finish();
      await runtime.shutdown();
      vi.restoreAllMocks();
      localStorage.clear();
    }
  },
  30_000,
);
