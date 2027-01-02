import type {
  EditorContextSource,
  EditorFocus,
} from "../../../contracts/composer/editorContext.ts";
import type { DocumentEditor } from "../../documents/types.ts";
import { freezeEditorFocus, sameFocus } from "./editorContext.ts";

type SaveEditor = Pick<DocumentEditor, "unsaved" | "snapshot" | "save">;

export class EditorSubmissionError extends Error {}

export function readCandidate(
  source: EditorContextSource | undefined,
  project: string | null,
  agentKey: string | undefined,
) {
  if (!project || !agentKey || !source?.verify) return;
  try {
    return freezeEditorFocus(source.read(project, agentKey));
  } catch {
    return undefined;
  }
}

interface Submission {
  readonly project: string;
  readonly agentKey?: string;
  readonly editor?: SaveEditor;
  readonly source?: EditorContextSource;
  readonly focus?: EditorFocus;
  readonly autoSave: boolean;
  current(): boolean;
  confirm(count: number): Promise<boolean>;
}

/** 原地同步放行干净且无引用的普通输入。保存和授权期间始终使用首次提交的目标。 */
export function prepareEditorSubmission(input: Submission) {
  const { project, agentKey, editor, source, focus } = input;
  const dirty = editor?.unsaved(project).map(({ path }) => {
    const doc = editor.snapshot(path);
    return { path, docId: doc?.docId, version: doc?.bufferVersion };
  }) ?? [];
  if (!dirty.length && !focus) return;

  const check = () => {
    if (!input.current() || (focus && !sameFocus(
      focus,
      readCandidate(source, project, agentKey),
    ))) throw new EditorSubmissionError("发送目标、草稿或编辑器引用已变化，请确认后重发");
  };

  return (async () => {
    check();
    if (editor && dirty.length) {
      if (!input.autoSave && !(await input.confirm(dirty.length))) return false;
      for (const { path, docId, version } of dirty) {
        check();
        const doc = editor.snapshot(path);
        if (!doc || !docId || doc.docId !== docId || doc.bufferVersion !== version)
          throw new EditorSubmissionError("待保存文件已变化，请确认后重发");
        if (doc.conflict)
          throw new EditorSubmissionError("当前项目有文件冲突，解决后再发送");
        if (!(await editor.save(path)))
          throw new EditorSubmissionError("当前项目有文件未保存，消息未发送");
      }
      check();
    }
    if (focus) {
      if (!source?.verify || !agentKey ||
          await source.verify(project, agentKey, focus) !== true)
        throw new EditorSubmissionError("当前代码引用已不可用，移除或重新选择后再发送");
      check();
    }
    if (editor?.unsaved(project).length)
      throw new EditorSubmissionError("仍有文件未保存，请确认后重发");
    return true;
  })();
}
