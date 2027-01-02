import { pathKey } from "../../../shared/panelPaths.ts";
import { createStore } from "zustand/vanilla";
import type {
  ForegroundPlace,
  ProjectAnnotationEditor,
  ProjectService,
} from "../service.ts";
import type { AnnotationDraftTarget } from "../types.ts";
import { emptyAnnotationDraft, type AnnotationDraftService } from "./annotationTypes.ts";
import { composerScopeKey, draftScopeKey } from "./scope.ts";

export function createAnnotationEditing(
  drafts: AnnotationDraftService,
  workspace: ProjectService["projects"]["workspace"],
  session: ProjectService["conversation"]["foreground"]["session"],
  navigation: Pick<ProjectService["sessions"], "showConversation" | "startNewSession">,
) {
  let active = true;
  /** 当前会话显示在插件页面上时，右侧边栏看的项目和会话不在一个目录。 */
  const place = createStore<{ readonly at: ForegroundPlace | null }>(() => ({
    at: null,
  }));
  const targets = new Map<string, AnnotationDraftTarget>();
  const scopes = new WeakMap<AnnotationDraftTarget, string>();

  function targetFor(scope: string): AnnotationDraftTarget {
    const existing = targets.get(scope);
    if (existing) return existing;
    const target = Object.freeze({}) as AnnotationDraftTarget;
    targets.set(scope, target);
    scopes.set(target, scope);
    return target;
  }

  function placedScope(project: string): string | undefined {
    const { at } = place.getState();
    const { activePath } = workspace.getState();
    if (!at || !activePath || pathKey(at.project) !== pathKey(project)) return undefined;
    return composerScopeKey(activePath, null, undefined, at.draftOwner);
  }

  function contextFor(project: string) {
    const placed = placedScope(project);
    if (placed)
      return { target: targetFor(placed), showExisting: false, startNew: false };
    const { activePath } = workspace.getState();
    const { openingSessionId, activeSessionId, agentKey, isBound } = session.getState();
    const sameProject = activePath !== null && pathKey(activePath) === pathKey(project);
    const sessionId = sameProject ? openingSessionId ?? activeSessionId : null;
    return {
      target: targetFor(draftScopeKey(sameProject ? activePath : project, sessionId, agentKey)),
      showExisting: sameProject && isBound,
      startNew: sessionId === null,
    };
  }

  const scopeOf = (target: AnnotationDraftTarget) => active ? scopes.get(target) : undefined;
  const annotationsFor = (scope: string) =>
    drafts.getState().drafts[scope]?.annotations ?? emptyAnnotationDraft.annotations;
  const noSubscription = () => {};
  const editor: ProjectAnnotationEditor = {
    activeScope(project) {
      const placed = active ? placedScope(project) : undefined;
      if (placed) return placed;
      const { activePath } = workspace.getState();
      const { openingSessionId } = session.getState();
      if (!active || !activePath || openingSessionId || pathKey(activePath) !== pathKey(project)) return;
      return scopeOf(contextFor(project).target);
    },
    current: (project) => active ? contextFor(project).target : undefined,
    subscribeTarget(listener) {
      if (!active) return noSubscription;
      const unlistenWorkspace = workspace.subscribe((state, previous) => {
        if (active && state.activePath !== previous.activePath) listener();
      });
      const unlistenSession = session.subscribe((state, previous) => {
        if (
          active &&
          (state.agentKey !== previous.agentKey || state.openingSessionId !== previous.openingSessionId ||
            (state.openingSessionId ?? state.activeSessionId) !==
              (previous.openingSessionId ?? previous.activeSessionId))
        ) listener();
      });
      const unlistenPlace = place.subscribe(() => {
        if (active) listener();
      });
      return () => {
        unlistenPlace();
        unlistenWorkspace();
        unlistenSession();
      };
    },
    read(target) {
      const scope = scopeOf(target);
      return scope ? annotationsFor(scope) : emptyAnnotationDraft.annotations;
    },
    subscribeDrafts(listener) {
      if (!active) return noSubscription;
      return drafts.subscribe((state, previous) => {
        if (active && state.drafts !== previous.drafts) listener();
      });
    },
    ensure(target) {
      const scope = scopeOf(target);
      if (scope) drafts.ensure(scope);
    },
    upsert(target, annotation) {
      const scope = scopeOf(target);
      if (!scope) return "批注草稿已关闭";
      drafts.ensure(scope);
      const current = annotationsFor(scope);
      const updated = current.some(({ id }) => id === annotation.id)
        ? current.map((item) => item.id === annotation.id ? annotation : item)
        : [...current, annotation];
      return drafts.put(scope, updated) ? null : drafts.getState().error ?? "批注未保存";
    },
    remove(target, id) {
      const scope = scopeOf(target);
      if (!scope) return false;
      drafts.ensure(scope);
      return drafts.put(scope, annotationsFor(scope).filter((item) => item.id !== id));
    },
    followPromotion(target, listener) {
      const scope = scopeOf(target);
      if (!scope) return noSubscription;
      return drafts.subscribe((state, previous) => {
        const next = state.migrations[scope];
        if (active && next && next !== previous.migrations[scope]) listener(targetFor(next));
      });
    },
    async showAfterSave(project, target) {
      if (!active) return;
      const current = contextFor(project);
      if (current.target !== target) return;
      if (current.showExisting) navigation.showConversation(project);
      else if (current.startNew) return navigation.startNewSession(project);
    },
  };
  return {
    editor,
    place: (at: ForegroundPlace | null) => {
      if (active) place.setState({ at });
    },
    dispose() {
      active = false;
      targets.clear();
    },
  };
}
