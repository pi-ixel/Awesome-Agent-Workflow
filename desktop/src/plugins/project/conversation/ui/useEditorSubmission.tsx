import { useLayoutEffect, useReducer, useRef, useState } from "react";
import type { EditorFocus } from "../../../../contracts/composer/editorContext.ts";
import type { DocumentAnnotation } from "../../../../shared/annotations/types.ts";
import { pathKey, projectFolderPath } from "../../../../shared/panelPaths.ts";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import type { WorkspaceFileReference } from "../../../../shared/workspaceFileReference.ts";
import { useEditorPreferences } from "../../../workbench/service.ts";
import { useConversation } from "../../ui/bindings/conversationView.ts";
import { useWorkspaceService } from "../../ui/bindings/workspaceView.ts";
import type { EditorContext } from "../editorContext.ts";
import {
  EditorSubmissionError,
  prepareEditorSubmission,
  readCandidate,
} from "../editorSubmission.ts";
import type { ConversationDocumentView } from "./documentView.ts";

// 仅记不透明的选区身份。组件重挂仍有效，文档释放后不保留路径和正文。
const consumed = new WeakSet<object>();

interface Input {
  readonly documents?: ConversationDocumentView["fileReferences"];
  readonly project: string | null;
  readonly agentKey?: string;
  readonly sessionId: string | null;
  readonly scope: string | null;
  readonly files: readonly WorkspaceFileReference[];
  readonly annotations: readonly DocumentAnnotation[];
  readonly draft: string;
  readonly attachments: object;
  readonly annotationDraft: object;
  readonly running: boolean;
  readonly blocked: boolean;
  readonly hideDetails: boolean;
  readonly extension: object | null;
  readonly report: (message: string) => void;
}

function duplicate(input: Input, focus: EditorFocus) {
  if (!input.project) return false;
  const root = projectFolderPath(input.project).replace(/[\\/]+$/, "");
  const path = pathKey(root + "/" + focus.path);
  const selection = focus.selection;
  if (!selection) return input.files.some((file) => pathKey(file.path) === path);
  return input.annotations.some((annotation) => {
    if (
      annotation.diff || annotation.project !== input.project ||
      pathKey(annotation.path) !== path || annotation.quote !== selection.text ||
      annotation.startLine !== selection.from.line + 1 ||
      annotation.endLine !== selection.to.line + 1
    ) return false;
    const doc = input.documents?.editor?.snapshot(annotation.path);
    if (!doc || doc.docId !== focus.docId || doc.bufferVersion !== focus.version)
      return false;
    const text = doc.text.replace(/\r\n?/g, "\n");
    const start = annotation.offset;
    return (
      text.slice(start, start + selection.text.length) === selection.text &&
      start - text.lastIndexOf("\n", start - 1) - 1 === selection.from.column
    );
  });
}

interface Decision {
  count: number;
  choose(save: boolean): void;
}

export function useEditorSubmission(input: Input) {
  const { documents, project, agentKey, sessionId, scope, extension } = input;
  const preferences = useEditorPreferences(project);
  const enabled = !input.hideDetails &&
    (!("editorContext" in preferences) || preferences.editorContext === true);
  const source = documents?.editorContext;
  const workspace = useWorkspaceService();
  const session = useConversation()?.session;
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<Decision>();
  const pending = useRef<{ cancel?: () => void } | null>(null);
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => {
    if (!enabled || !source || extension) return;
    return source.subscribe(refresh);
  }, [enabled, source, extension]);

  const candidate = enabled && !extension && scope && !removed.has(scope)
    ? readCandidate(source, project, agentKey)
    : undefined;
  const token = candidate && project && agentKey
    ? source?.selectionToken?.(project, agentKey)
    : undefined;
  const focus = candidate && !(token && consumed.has(token)) && !duplicate(input, candidate)
    ? candidate
    : undefined;

  useLayoutEffect(() => {
    return () => {
      if (!pending.current) return;
      pending.current?.cancel?.();
      pending.current = null;
      setDecision(undefined);
      setBusy(false);
    };
  }, [documents, project, agentKey, sessionId, scope, extension, enabled, removed,
    input.attachments, input.annotationDraft, input.draft, input.running, input.blocked,
    preferences.autoSave]);

  function submit(dispatch: (context?: EditorContext) => void) {
    if (pending.current) return;
    if (!project || (!documents?.editor && !focus)) return dispatch();
    if (input.blocked) return;
    const attempt: { cancel?: () => void } = {};
    pending.current = attempt;
    const current = () =>
      pending.current === attempt &&
      documents?.isActive?.() !== false &&
      (!workspace || workspace.getState().activePath === project) &&
      (!session || (session.getState().agentKey === agentKey &&
        session.getState().activeSessionId === sessionId));
    const done = (ready: boolean) => {
      if (pending.current !== attempt) return;
      const send = ready && current();
      pending.current = null;
      setBusy(false);
      setDecision(undefined);
      if (send) dispatch(focus ? { version: 1, references: [focus] } : undefined);
    };
    const failure = (error: unknown) => {
      if (pending.current !== attempt) return;
      input.report(error instanceof EditorSubmissionError
        ? error.message : "保存或检查编辑器引用失败，消息未发送");
      done(false);
    };
    try {
      const result = prepareEditorSubmission({
        editor: documents?.editor,
        source, focus, project, agentKey, current,
        autoSave: preferences.autoSave,
        confirm: (count) => new Promise<boolean>((choose) => {
          attempt.cancel = () => choose(false);
          setDecision({ count, choose });
        }),
      });
      if (!result) return done(true);
      setBusy(true);
      void result.then(done, failure);
    } catch (error) {
      failure(error);
    }
  }

  const controls = decision ? (
    <div data-editor-submission="" className="flex items-center gap-2 px-3 pt-2 text-ui-caption text-ink-soft">
      <span>当前项目有 {decision.count} 个文件未保存</span>
      <ActionButton type="button" tone="secondary" size="compact"
        onClick={() => { setDecision(undefined); decision.choose(true); }}>
        保存后发送
      </ActionButton>
      <ActionButton type="button" tone="ghost" size="compact"
        onClick={() => decision.choose(false)}>取消</ActionButton>
    </div>
  ) : focus && scope ? (
    <div className="flex items-center gap-2 px-3 pt-2 text-ui-caption text-ink-mute">
      <span className="truncate" data-hint={focus.path}>
        {focus.path} · {focus.selection
          ? `选区 L${focus.selection.from.line + 1}–${focus.selection.to.line + 1}`
          : `L${focus.cursor.line + 1}:${focus.cursor.column + 1}`}
      </span>
      <ActionButton type="button" tone="ghost" size="compact"
        aria-label="移除本次编辑器引用"
        onClick={() => setRemoved(new Set(removed).add(scope))}>移除</ActionButton>
    </div>
  ) : null;

  return {
    controls,
    busy,
    submit,
    accepted() {
      if (token && !consumed.has(token)) {
        consumed.add(token);
        refresh();
      }
      if (scope && removed.has(scope)) {
        const next = new Set(removed);
        next.delete(scope);
        setRemoved(next);
      }
    },
  };
}
