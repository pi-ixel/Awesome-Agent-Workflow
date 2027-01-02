import { preferredModel } from "../conversation/modelPreference.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
import { draftModelDomain, SessionClosedError } from "../../agentRuntime/service.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { AnnotationDraftService } from "./annotationTypes.ts";
import { draftScopeKey } from "./draftStore.ts";
import type { createSessionStore } from "../conversation/sessionStore.ts";

interface SessionIdentity {
  readonly workspacePath: string;
  readonly cwd?: string;
  readonly disposed: boolean;
  readonly recovering?: boolean;
  readonly session: Pick<
    SessionPort,
    "sessionId" | "models" | "modes" | "configOptions" | "prepareDraft"
  >;
  readonly store: ReturnType<typeof createSessionStore>;
}

function selectPreferredModel(runtime: SessionIdentity) {
  const state = runtime.store.getState();
  if (!state.steerAgentId || state.pendingModelId !== null) return;
  const modelId = preferredModel(state.steerAgentId);
  if (
    modelId && modelId !== state.currentModelId &&
    state.availableModels.some((model) => model.modelId === modelId)
  ) runtime.store.setState({ pendingModelId: modelId });
}

export function completeSessionIdentity(
  runtime: SessionIdentity,
  sessionId: string,
  options: {
    annotationDrafts?: AnnotationDraftService;
    restored?: boolean;
    inheritModel?: boolean;
    publish: () => void;
  },
): void | Promise<void> {
  if (
    runtime.disposed ||
    runtime.recovering ||
    runtime.session.sessionId !== sessionId
  )
    throw new SessionClosedError("会话已失效，不能绑定历史或草稿");
  const state = runtime.store.getState();
  options.annotationDrafts?.migrate(
    draftScopeKey(runtime.workspacePath, null, state.agentKey),
    draftScopeKey(runtime.workspacePath, sessionId, state.agentKey),
  );
  state.setSessionModels(
    runtime.session.models?.availableModels ?? [],
    runtime.session.models?.currentModelId ?? null,
  );
  if (options.inheritModel) selectPreferredModel(runtime);
  state.setSessionModes(
    runtime.session.modes?.availableModes ?? [],
    runtime.session.modes?.currentModeId,
  );
  state.setSessionConfig(runtime.session.configOptions ?? []);
  const scope = `${pathKey(runtime.workspacePath)}#${sessionId}`;
  const target = state.setSessionLogTarget(scope);
  const publish = () => {
    if (runtime.disposed || runtime.recovering || runtime.session.sessionId !== sessionId)
      throw new SessionClosedError("会话已失效，不能绑定历史或草稿");
    void state.flushSessionLog();
    runtime.store.setState({ firstPromptPending: !options.restored });
    options.publish();
    state.openSession(sessionId);
  };
  const restoreAndPublish = () => {
    const restore = options.restored && state.items.length === 0 ? state.restoreSessionLog(scope) : undefined;
    if (restore) return restore.then(publish);
    publish();
  };
  if (target) return target.then(restoreAndPublish);
  return restoreAndPublish();
}

export function prepareDraftPromotion(
  runtime: SessionIdentity & {
    bindDraft(ensureSession: () => Promise<void> | void): void;
  },
  annotationDrafts: AnnotationDraftService,
  create: () => Promise<{ sessionId: string }>,
  isCurrent: () => boolean,
  publish: (sessionId: string) => void,
): void {
  const session = runtime.session;
  let initialized = false;
  draftModelDomain(session).prepare(runtime.cwd ?? runtime.workspacePath, (models) => {
    if (!runtime.disposed && !runtime.recovering && runtime.session === session) {
      runtime.store
        .getState()
        .setSessionModels(
          models.availableModels,
          models.currentModelId ?? null,
        );
      if (!initialized && models.availableModels.length && !session.sessionId) {
        initialized = true;
        selectPreferredModel(runtime);
      }
    }
  });
  const assertBound = () => {
    if (runtime.disposed || runtime.recovering || runtime.session !== session)
      throw new SessionClosedError("旧连接已失效，保留新会话草稿");
  };
  runtime.bindDraft(() => {
    assertBound();
    if (!isCurrent())
      throw new SessionClosedError(
        "Agent 已切换，请等待当前 Agent 连接就绪后再发送",
      );
    if (session.sessionId !== null && runtime.store.getState().activeSessionId === session.sessionId) return;
    return create().then((created) => {
      assertBound();
      if (!isCurrent()) throw new SessionClosedError("Agent 已切换，保留新会话草稿");
      return completeSessionIdentity(runtime, created.sessionId, {
        annotationDrafts,
        publish: () => publish(created.sessionId),
      });
    });
  });
}
