import type { Context } from "cordis";
import { useCallback, useEffect } from "react";
import { createStore, useStore } from "zustand";
import { DatabaseIcon, GlobeIcon } from "../../../shared/ui/icons.tsx";
import { isRemoteProjectPath, pathKey } from "../../../shared/panelPaths.ts";
import { draftBrowserSession } from "../../../shared/browser/panelSession.ts";
import { BrowserPanel, type BrowserOpenTarget } from "./BrowserPanel.tsx";
import {
  BrowserAgentControlSettings,
  BrowserViewSettings,
  type BrowserSettingsSession,
} from "./settings.tsx";
import { BrowserDataSettings } from "./BrowserDataSettings.tsx";
import { BrowserToolRecovery } from "./BrowserToolRecovery.tsx";
import { encodeBrowserElementMessage } from "../../../shared/browser/elementReferenceMessage.ts";

export const name = "browser-workbench";
export const inject = ["host", "workbench", "project", "account"];

export function apply(ctx: Context): void {
  const sessions = createStore(() => new Map<string, BrowserSettingsSession>());
  ctx.effect(
    () =>
      ctx.workbench.registerExit({
        id: "browser-tabs",
        checkpoint: async () => {
          await Promise.all(
            [...sessions.getState().values()].map(
              async (session) => await session.restore.flush?.(),
            ),
          );
        },
      }),
    "browser:tabs-checkpoint",
  );
  const scopeKey = (
    workspaceId: string | undefined,
    sessionId: string | undefined,
  ) => JSON.stringify([workspaceId, sessionId]);

  function browserSession(project: string) {
    const panels = ctx.workbench.panels.getState();
    const scope = panels.scopes[pathKey(project)];
    if (!scope) return `manual:${project}`;
    if (scope.archived) return "archived:" + scope.key;
    return scope.session ?? draftBrowserSession(project, scope.agent);
  }
  /** 浏览器跟着会话：会话不在这个项目里时，用会话自己的工作区。 */
  const browserWorkspace = (project: string) =>
    ctx.workbench.panels.getState().scopes[pathKey(project)]?.workspace ??
    project;
  function useSettingsScope() {
    const project =
      useStore(ctx.workbench.navigation, (state) => state.contextPath) ??
      undefined;
    const workspaceId = useStore(ctx.workbench.panels, () =>
      project ? browserWorkspace(project) : undefined,
    );
    const sessionId = useStore(ctx.workbench.panels, () =>
      project ? browserSession(project) : undefined,
    );
    const key = scopeKey(workspaceId, sessionId);
    const browser = useStore(sessions, (state) => state.get(key));
    return {
      key,
      workspaceId,
      sessionId: browser ? sessionId : undefined,
      browser,
    };
  }

  let pending:
    { id: string; target: BrowserOpenTarget; sessionId: string } | undefined;
  const takeTarget = (id: unknown, sessionId: string) => {
    if (!pending || pending.id !== id || pending.sessionId !== sessionId)
      return;
    const target = pending.target;
    pending = undefined;
    return target;
  };
  ctx.effect(
    () =>
      ctx.workbench.register("pathResolvers", {
        id: "browser",
        label: "在内嵌浏览器打开",
        Icon: GlobeIcon,
        supports: (target) =>
          target.kind === "url" ||
          (target.kind === "file" &&
            /\.html$/i.test(target.path) &&
            !isRemoteProjectPath(target.path) &&
            ctx.host.browser.isLocalHtmlAvailable()),
        resolve(target, project) {
          const id = crypto.randomUUID();
          pending = {
            id,
            target: {
              kind: target.kind === "url" ? "url" : "html",
              path: target.path,
            },
            sessionId: browserSession(project),
          };
          return { id: "browser", kind: "browser", data: { requestId: id } };
        },
      }),
    "browser:path-resolver",
  );
  ctx.effect(
    () =>
      ctx.workbench.register("settings", {
        id: "browser",
        group: "agent",
        order: 45,
        label: "浏览器",
        Icon: GlobeIcon,
        View: () => {
          const { key, sessionId, browser } = useSettingsScope();
          return (
            <div className="space-y-6">
              <BrowserAgentControlSettings host={ctx.host.browser} />
              <BrowserViewSettings
                key={key}
                host={ctx.host.browser}
                sessionId={sessionId}
                browser={browser}
              />
            </div>
          );
        },
      }),
    "browser:settings",
  );
  ctx.effect(
    () =>
      ctx.workbench.register("settings", {
        id: "browser-data",
        group: "data",
        order: 82,
        label: "浏览器数据",
        Icon: DatabaseIcon,
        View: ({ active }) => {
          const { key, ...scope } = useSettingsScope();
          return (
            <BrowserDataSettings
              key={key}
              host={ctx.host.browser}
              active={active}
              onGlobalClear={() =>
                ctx.account.logout({ websiteDataCleared: true })
              }
              {...scope}
            />
          );
        },
      }),
    "browser:data-settings",
  );
  ctx.effect(
    () =>
      ctx.workbench.register("panels", {
        id: "browser",
        keepMounted: true,
        launcher: {
          label: "浏览器",
          description: "在项目会话中打开内嵌浏览器",
          searchHint: "browser web page",
          Icon: GlobeIcon,
          order: -20,
        },
        View: ({ project, visible, tab }) => {
          const activeSessionId = useStore(
            ctx.project.conversation.foreground.session,
            (state) => state.activeSessionId,
          );
          const agentKey = useStore(
            ctx.project.conversation.foreground.session,
            (state) => state.agentKey,
          );
          const lastSessionId = useStore(
            ctx.project.conversation.foreground.runtime,
            (state) => state.lastSessionId,
          );
          const browserError = useStore(
            ctx.project.conversation.foreground.runtime,
            (state) => state.browserError,
          );
          const toolNames = useStore(
            ctx.project.conversation.foreground.runtime,
            (state) => state.runtime.toolNames,
          );
          const toolInventoryKnown = useStore(
            ctx.project.conversation.foreground.runtime,
            (state) => state.runtime.toolInventoryKnown,
          );
          const mcpFailures = useStore(
            ctx.project.conversation.foreground.runtime,
            (state) =>
              state.runtime.mcpFailuresKnown
                ? state.runtime.mcpFailures
                : undefined,
          );
          const sessionId = useStore(ctx.workbench.panels, () =>
            browserSession(project),
          );
          const workspaceId = useStore(ctx.workbench.panels, () =>
            browserWorkspace(project),
          );
          const temporary = useStore(
            ctx.workbench.panels,
            (state) => state.scopes[pathKey(project)]?.archived,
          );
          useEffect(() => {
            if (!temporary) return;
            return () => {
              void ctx.host.browser.closeSession(sessionId).catch(() => {});
              void ctx.host.browser
                .forgetRestore({ workspaceId, sessionId })
                .catch(() => {});
            };
          }, [temporary, workspaceId, sessionId]);
          const publishSettingsSession = useCallback(
            (state: BrowserSettingsSession | null) => {
              sessions.setState((current) => {
                const key = scopeKey(workspaceId, sessionId);
                if (!state && !current.has(key)) return current;
                const next = new Map(current);
                if (state) next.set(key, state);
                else next.delete(key);
                return next;
              }, true);
            },
            [workspaceId, sessionId],
          );
          return (
            <div className="flex h-full min-h-0 flex-col">
              {activeSessionId && activeSessionId === sessionId && agentKey && (
                <BrowserToolRecovery
                  host={ctx.host.browser}
                  project={ctx.project}
                  workspacePath={workspaceId}
                  agentKey={agentKey}
                  sessionId={activeSessionId}
                  browserError={browserError}
                  runtime={{
                    lastSessionId,
                    toolNames,
                    toolInventoryKnown,
                    mcpFailures,
                  }}
                />
              )}
              <div className="min-h-0 flex-1">
                <BrowserPanel
                  host={ctx.host.browser}
                  sessionId={sessionId}
                  workspaceId={workspaceId}
                  agentKey={agentKey ?? undefined}
                  visible={visible}
                  requestId={tab?.data?.requestId}
                  takeTarget={takeTarget}
                  onSettingsSession={publishSettingsSession}
                />
              </div>
            </div>
          );
        },
      }),
    "browser:workbench-panel",
  );
  ctx.effect(() => {
    let active = true;
    let unsubscribe = () => {};
    void ctx.host.browser
      .onVisibility(({ sessionId, visible }) => {
        if (!active) return;
        const current = ctx.workbench.navigation.getState();
        const project = current.contextPath;
        if (!project) return;
        if (sessionId !== browserSession(project)) return;
        const panels = ctx.workbench.panels.getState();
        if (visible) {
          panels.openTab(project, { id: "browser", kind: "browser" });
        } else if (panels.projects[pathKey(project)]?.active === "browser") {
          panels.collapse(project);
        }
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, "browser:workbench-visibility");
  ctx.effect(() => {
    let active = true;
    let unsubscribe = () => {};
    void ctx.host.browser
      .onUserTakeover(({ sessionId }) => {
        if (!active) return;
        const project = ctx.workbench.navigation.getState().contextPath;
        if (!project) return;
        const session = ctx.project.conversation.foreground.session.getState();
        if (
          sessionId !== session.activeSessionId ||
          !session.isAgentRunning ||
          session.turnState !== "running" ||
          !session.agentKey
        )
          return;
        ctx.project.conversation.cancel({
          workspacePath: browserWorkspace(project),
          agentKey: session.agentKey,
          sessionId,
        });
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, "browser:workbench-user-takeover");
  ctx.effect(() => {
    let active = true;
    let unsubscribe = () => {};
    void ctx.host.browser
      .onElement((element) => {
        if (!active) return;
        const project = ctx.workbench.navigation.getState().contextPath;
        if (!project) return;
        if (element.sessionId !== browserSession(project)) return;
        ctx.project.drafts.composer.prefill(
          encodeBrowserElementMessage("", [element]),
        );
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, "browser:workbench-element-reference");
}
