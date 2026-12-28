import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import type { DocumentEditor, DocumentSnapshot } from "../types.ts";
import type { DocumentsService } from "../service.ts";

import { pathKey, pathName } from "../../../shared/panelPaths.ts";
import {
  editableSource,
  inspect,
  sourceContents,
} from "../files/textWindow.ts";
import { markdownUnsaved } from "../editor/editor.ts";
import { ActionButton, DangerButton } from "../../../shared/ui/controls.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";

function DocumentDialog({
  label,
  onCancel,
  children,
}: {
  label: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null),
    cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  }, [onCancel]);
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
    const handle = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel.current();
      }
      if (event.key === "Tab") {
        const buttons = Array.from(
          root.current?.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ) ?? [],
        );
        if (!buttons.length) return;
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        event.preventDefault();
        buttons[
          (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length
        ]?.focus();
      }
    };
    window.addEventListener("keydown", handle, true);
    return () => {
      window.removeEventListener("keydown", handle, true);
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  return createPortal(
    <ModalShell label={label} layer="foreground" onDismiss={onCancel}>
      <div
        ref={root}
        className="space-y-4 p-5 text-sm leading-relaxed text-ink-soft"
      >
        <h2 className="text-ui-lg font-semibold text-ink">{label}</h2>
        {children}
      </div>
    </ModalShell>,
    document.body,
  );
}
export function MarkdownDocumentDialogs({
  editor,
}: {
  editor: DocumentEditor;
}) {
  const open = useStore(editor.state, (state) => state.confirmation);
  const project = useStore(editor.state, (state) => state.confirmationProject);
  const paths = useStore(editor.state, (state) => state.confirmationPaths);
  const documents = useStore(editor.state, (state) => state.documents);
  const error = useStore(editor.state, (state) => state.promptError);
  const [busy, setBusy] = useState(false);
  if (!open) return null;
  const dirty =
    project === undefined
      ? Object.values(documents).filter(markdownUnsaved)
      : editor.unsaved(project);
  const keys = paths && new Set(paths.map((path) => pathKey(path)));
  const unsaved = keys ? dirty.filter((doc) => keys.has(pathKey(doc.path))) : dirty;
  const choose = (choice: "save" | "discard" | "cancel") => {
    if (busy) return;
    setBusy(true);
    void editor.settle(choice).finally(() => setBusy(false));
  };
  return (
    <DocumentDialog
      label={
        unsaved.every((doc) => /\.(md|markdown)$/i.test(doc.path))
          ? "保存 Markdown 修改？"
          : "保存文件修改？"
      }
      onCancel={() => choose("cancel")}
    >
      <p className="text-ink-subtle">
        以下文件尚未保存，继续切换或关闭前请选择如何处理。
      </p>
      <ul className="my-3 max-h-40 overflow-auto">
        {unsaved.map((doc) => (
          <li key={doc.path} className="break-all py-1" data-hint={doc.path}>
            {pathName(doc.path)}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="mb-3 text-danger-ink">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <ActionButton
          tone="secondary"
          type="submit"
          data-cancel
          disabled={busy}
          className="px-3 py-1.5 text-sm whitespace-nowrap"
          onClick={() => choose("cancel")}
        >
          取消
        </ActionButton>
        <DangerButton
          disabled={busy}
          className="px-3 py-1.5 text-sm whitespace-nowrap"
          onClick={() => choose("discard")}
        >
          放弃修改
        </DangerButton>
        <ActionButton
          tone="primary"
          type="submit"
          disabled={busy}
          className="px-3 py-1.5 text-sm whitespace-nowrap"
          onClick={() => choose("save")}
        >
          {busy ? "正在保存…" : "保存"}
        </ActionButton>
      </div>
    </DocumentDialog>
  );
}
// 同一份已打开的源码可能超过普通预览上限。重载与覆盖前必须读取完整且版本一致的磁盘内容。
async function readConflictDisk(
  documents: DocumentsService,
  path: string,
  valid: () => boolean,
) {
  const read = documents.textWindow;
  if (read) {
    const chunk = await read(path, { op: "read", offset: 0 });
    if (!valid()) throw Error("文件状态已变化，请重新确认");
    if (chunk) {
      const info = inspect(path, chunk);
      if (info) {
        if (!editableSource(path, info))
          throw Error("文件编码、格式或分段编辑状态已变化，已保留本地内容");
        return sourceContents(
          chunk,
          (offset) => read(path, { op: "read", offset }),
          valid,
        );
      }
    }
  }
  const disk = await documents.preview(path);
  if (disk.kind !== "text") throw Error("文件不再是文本，未放弃编辑内容");
  return disk.content;
}

export function MarkdownConflictActions({
  documents,
  path,
}: {
  documents: DocumentsService;
  path: string;
}) {
  const { editor } = documents;
  const doc = useStore(editor.state, (state) => state.documents[pathKey(path)]);
  const [decision, setDecision] = useState<{
    action: "reload" | "overwrite";
    snapshot: DocumentSnapshot;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(0);
  useLayoutEffect(() => {
    return () => {
      lifetime.current++;
    };
  }, [editor, path]);
  if (decision && decision.snapshot.docId !== doc?.docId) setDecision(null);
  if (!doc) return null;
  const execute = async () => {
    if (!decision || busy) return;
    const { snapshot: before, action } = decision;
    const ticket = lifetime.current;
    const valid = () => {
      const current = editor.snapshot(path);
      return (
        lifetime.current === ticket &&
        current?.docId === before.docId &&
        !current.saving &&
        current.bufferVersion === before.bufferVersion &&
        current.base === before.base &&
        current.externalBase === before.externalBase
      );
    };
    setBusy(true);
    try {
      if (!valid()) throw Error("文件状态已变化，请重新确认");
      const disk = await readConflictDisk(documents, path, valid);
      if (!valid()) throw Error("文件状态已变化，请重新确认");
      if (action === "overwrite") {
        if (disk !== before.externalBase) {
          editor.receive(path, disk);
          setDecision(null);
          return;
        }
        if (await editor.save(path, true)) setDecision(null);
      } else {
        editor.discard(path);
        editor.receive(path, disk);
        setDecision(null);
      }
    } catch (error) {
      if (
        lifetime.current === ticket &&
        editor.snapshot(path)?.docId === before.docId
      ) {
        if (!valid()) setDecision(null);
        editor.fail(
          path,
          error instanceof Error ? error.message : String(error),
        );
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {doc.recoveryError && (
        <p
          role="alert"
          className="border-b border-line px-3 py-2 text-ui-sm text-warn-ink"
        >
          {doc.recoveryError}
        </p>
      )}
      {doc.recovered && !doc.conflict && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-line px-3 py-2 text-ui-sm"
        >
          <span>已恢复未保存内容。请核对后保存，自动保存已暂停。</span>
          <ActionButton
            size="regular"
            tone="secondary"
            disabled={doc.saving}
            onClick={() => void editor.save(path)}
          >
            保存
          </ActionButton>
          <ActionButton
            size="regular"
            tone="ghost"
            disabled={doc.saving}
            onClick={() => setDecision({ action: "reload", snapshot: doc })}
          >
            放弃恢复
          </ActionButton>
        </div>
      )}
      {doc.conflict || doc.error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-ui-sm text-danger-ink"
        >
          <span className="min-w-0 flex-1 break-words">
            {doc.conflict && "磁盘文件已变化，本地编辑已保留。"}
            {doc.error}
          </span>
          <ActionButton
            tone="secondary"
            type="submit"
            className="px-2 py-1"
            disabled={doc.saving}
            onClick={() => setDecision({ action: "reload", snapshot: doc })}
          >
            重新载入
          </ActionButton>
          {doc.conflict ? (
            <DangerButton
              className="px-2 py-1"
              disabled={doc.saving}
              onClick={() =>
                setDecision({ action: "overwrite", snapshot: doc })
              }
            >
              覆盖保存…
            </DangerButton>
          ) : null}
        </div>
      ) : null}
      {decision ? (
        <DocumentDialog
          label={
            decision.action === "reload"
              ? "放弃本地修改并重新载入？"
              : "覆盖磁盘文件？"
          }
          onCancel={() => {
            if (!busy) setDecision(null);
          }}
        >
          <p className="mb-4 break-all">{path}</p>
          <p className="mb-4 text-ink-subtle">
            {decision.action === "reload"
              ? "重新载入将放弃此文件未保存的编辑。"
              : "磁盘上其他程序的修改将被当前编辑内容替换。"}
          </p>
          {doc.error ? (
            <p className="mb-3 text-danger-ink">{doc.error}</p>
          ) : null}
          <div className="flex justify-end gap-2">
            <ActionButton
              tone="secondary"
              type="submit"
              data-cancel
              disabled={busy}
              className="px-3 py-1.5 text-sm whitespace-nowrap"
              onClick={() => setDecision(null)}
            >
              取消
            </ActionButton>
            <DangerButton
              disabled={busy}
              className="px-3 py-1.5 text-sm whitespace-nowrap"
              onClick={() => {
                void execute();
              }}
            >
              {busy
                ? "处理中…"
                : decision.action === "reload"
                  ? "放弃并重新载入"
                  : "覆盖保存"}
            </DangerButton>
          </div>
        </DocumentDialog>
      ) : null}
    </>
  );
}
