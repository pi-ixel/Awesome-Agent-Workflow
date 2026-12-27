import {
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { insidePath, projectFolderPath } from "../../../shared/panelPaths.ts";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import { DocumentAnnotationContext } from "../ui/annotationView.ts";
import { documentRevision, validAnnotation } from "../annotations/anchors.ts";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
import { dropReference } from "../ui/fileActions.ts";

const idle = () => () => {};
function offset(lines: string[], point: { line: number; character: number }) {
  const { line, character } = point;
  const current = lines[line];
  if (
    current === undefined ||
    !Number.isSafeInteger(line) ||
    !Number.isSafeInteger(character) ||
    character < 0 ||
    character > current.replace(/\r$/, "").length
  )
    return -1;
  let at = character;
  for (let i = 0; i < line; i++) at += lines[i]!.length + 1;
  return at;
}
// 用户按下加号时绑定草稿，异步读取结束后不能重新寻找另一个会话。
export function useDraftContext(project: string) {
  const editor = useContext(DocumentAnnotationContext);
  const notify = useFeedback();
  const scope = useSyncExternalStore(editor?.subscribeTarget ?? idle, () =>
    editor?.activeScope?.(project),
  );
  const revision = useRef(0);
  useLayoutEffect(() => {
    const invalidate = () => {
      revision.current++;
    };
    const off = editor?.subscribeTarget(invalidate);
    return () => {
      invalidate();
      off?.();
    };
  }, [editor, project]);
  if (!editor || !scope) return;
  return () => {
    const ticket = revision.current;
    const target = editor.current(project);
    return (path: string, location?: DefinitionTarget) => {
      const warn = (message: string) => notify?.({ message, variant: "warn" });
      if (
        !target ||
        ticket !== revision.current ||
        editor.activeScope?.(project) !== scope ||
        editor.current(project) !== target ||
        !insidePath(projectFolderPath(project), path)
      )
        return warn("会话输入内容或工作区已变化，请重新选择");
      if (!location) {
        const composers = Array.from(
          document.querySelectorAll<HTMLElement>("[data-workspace-file-drop]"),
        ).filter(
          (el) =>
            el.dataset.workspaceFileDrop === scope &&
            el.getClientRects().length,
        );
        if (
          composers.length !== 1 ||
          !dropReference(composers[0]!, {
            path,
            name: path.split(/[\\/]/).pop()!,
            type: "file",
          })
        )
          return warn("请先打开当前会话的输入框");
        notify?.({ message: "已请求添加文件引用", variant: "info" });
        return;
      }
      const { text, range } = location;
      const lines = text.split("\n");
      const start = offset(lines, range.start),
        end = offset(lines, range.end);
      if (location.path !== path || start < 0 || end <= start)
        return warn("无法核实代码位置");
      const annotation = {
        id: crypto.randomUUID(),
        project,
        path,
        source: true,
        offset: start,
        startLine: range.start.line + 1,
        endLine: range.end.line + 1,
        quote: text.slice(start, end),
        prefix: text.slice(Math.max(0, start - 64), start),
        suffix: text.slice(end, end + 64),
        revision: documentRevision(text),
        comment: "",
      };
      if (!validAnnotation(annotation)) return warn("代码选区过长或不可用");
      editor.ensure(target);
      if (
        editor
          .read(target)
          .some(
            (a) =>
              a.source &&
              !a.diff &&
              a.path === path &&
              a.revision === annotation.revision &&
              a.offset === start &&
              a.quote === annotation.quote,
          )
      )
        return warn("此位置已在当前会话输入框中");
      const error = editor.upsert(target, annotation);
      if (error) return warn(error);
      notify?.({ message: "已加入当前会话", variant: "ok" });
    };
  };
}
