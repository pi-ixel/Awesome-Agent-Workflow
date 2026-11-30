import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { OfficeFormat } from "../../../contracts/office/types.ts";
import { pathKey, pathName } from "../../../shared/panelPaths.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import type { HostDialogs } from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { WorkbenchAppearance } from "../../workbench/types.ts";
import type { OfficeEditor, OfficeEditorOptions } from "../editors/editor.ts";
import type { OfficeDocument, OfficeService } from "../service.ts";
import { prepareOfficeEdit } from "../model/agentEdit.ts";
import "./office.css";

const editors = {
  docx: () => import("../editors/docs.ts"),
  xlsx: () => import("../editors/sheets.ts"),
  pptx: () => import("../editors/slides.ts"),
  pdf: () => import("../editors/pdf.ts"),
} satisfies Record<
  OfficeFormat,
  () => Promise<{
    openEditor(
      options: OfficeEditorOptions,
    ): OfficeEditor | Promise<OfficeEditor>;
  }>
>;

interface Props {
  readonly path: string;
  readonly format: OfficeFormat;
  readonly project: string;
  readonly office: OfficeService;
  readonly dialogs: HostDialogs;
  readonly appearance: WorkbenchAppearance;
  readonly conversation: ProjectService;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function OfficePanel({
  path,
  format,
  project,
  office,
  dialogs,
  appearance,
  conversation,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<OfficeEditor | null>(null);
  const selectedTarget =
    useRef<ReturnType<NonNullable<OfficeEditor["target"]>>>(undefined);
  const selectedVersion = useRef(0);
  const busy = useRef(false);
  const [document, setDocument] = useState<OfficeDocument>();
  const generation = useRef(0);
  const stopAgent = useRef<(() => void) | undefined>(undefined);
  const [editorVersion, setEditorVersion] = useState(0);
  const [ready, setReady] = useState<{
    version: number;
    previewOnly?: boolean;
  }>();
  const isReady = ready?.version === editorVersion;
  const [isBusy, setIsBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [openFailed, setOpenFailed] = useState(false);
  const [note, setNote] = useState<{ quote: string; text: string }>();
  const { theme } = useSyncExternalStore(
    appearance.subscribe,
    appearance.getSnapshot,
  );

  useEffect(() => {
    let active = true;
    void office.open(path).then(
      (opened) => {
        if (!active) return;
        setDocument(opened);
        if (opened.isDirty) setStatus("已恢复本机编辑草稿");
      },
      (error: unknown) => {
        if (active) setStatus(message(error));
      },
    );
    return () => {
      active = false;
    };
  }, [office, path]);

  useEffect(() => {
    const host = container.current;
    if (!host || !document) return;
    let active = true;
    const init = new AbortController();
    setOpenFailed(false);
    let changed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let mounted: OfficeEditor | undefined;
    const viewport = host.ownerDocument.createElement("div");
    viewport.className = "office-editor-viewport";
    host.append(viewport);

    async function capture(force = false) {
      clearTimeout(timer);
      if ((!changed && !force) || !document || !mounted) return;
      await mounted.flush();
      if (!mounted || !changed) return;
      document.update(mounted.snapshot());
      changed = false;
    }

    const unregister = document.registerCapture(() => capture(true));
    void editors[format]()
      .then(async ({ openEditor }) => {
        await document.waitForEditor();
        if (!active) return;
        const instance = await openEditor({
          title: pathName(path),
          container: viewport,
          signal: init.signal,
          snapshot: structuredClone(document.draft.snapshot),
          isReadOnly: document.isReadOnly,
          isDark: appearance.getSnapshot().theme === "dark",
          onChange() {
            if (!active && !mounted) return;
            generation.current++;
            changed = true;
            clearTimeout(timer);
            timer = setTimeout(() => {
              void capture().catch((error: unknown) => {
                if (active) setStatus(message(error));
              });
            }, 250);
          },
        });
        if (!active) {
          instance.dispose();
          return;
        }
        document.initializeEditor(instance.snapshot());
        mounted = instance;
        editor.current = instance;
        setReady({ version: editorVersion, previewOnly: instance.previewOnly });
      })
      .catch((error: unknown) => {
        if (active) {
          setOpenFailed(true);
          setStatus(message(error));
        }
      });

    return () => {
      active = false;
      clearTimeout(timer);
      stopAgent.current?.();
      generation.current++;
      unregister();
      if (editor.current === mounted) editor.current = null;
      if (!mounted) {
        init.abort();
        viewport.remove();
        return;
      }
      const previous = mounted;
      document.closeEditor(async () => {
        await capture(true);
        await document.flush();
        previous.dispose();
        init.abort();
        mounted = undefined;
        viewport.remove();
      });
    };
  }, [appearance, document, editorVersion, format, path]);

  useEffect(() => {
    editor.current?.setDarkMode(theme === "dark");
  }, [theme]);

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setIsBusy(true);
    try {
      await action();
    } catch (error) {
      setStatus(message(error));
    } finally {
      busy.current = false;
      setIsBusy(false);
    }
  }

  async function save(isCopy: boolean) {
    if (!document) return;
    const destination = isCopy
      ? await dialogs.saveFile({
          defaultPath: path.replace(/\.[^.]+$/, `-副本.${format}`),
          filters: [{ name: format.toUpperCase(), extensions: [format] }],
        })
      : path;
    if (!destination) return;
    await document.finish();
    const result = await document.save(destination, !isCopy);
    switch (result.kind) {
      case "saved":
        setStatus(isCopy ? `已另存 ${pathName(destination)}` : "已保存");
        break;
      case "conflict":
        setStatus(
          isCopy
            ? "目标文件已存在，请换一个文件名。草稿已保留。"
            : "原文件已变化，请另存。草稿已保留。",
        );
        break;
      case "unsupported":
        setStatus(
          format === "pdf"
            ? "本地保存暂时无法把这项标注或编辑写入 PDF，草稿已保留。"
            : "本地保存暂时无法保留这项编辑，草稿已保留。",
        );
        break;
    }
  }

  async function saveNote(sendToAgent: boolean) {
    if (!document || !editor.current || !note || !note.text.trim()) return;
    const annotation = { note: note.text.trim(), quote: note.quote };
    if (!sendToAgent && format === "docx")
      await editor.current.annotate?.(annotation.note);
    await editor.current.flush();
    document.update(editor.current.snapshot(), annotation);
    await document.finish();
    if (!sendToAgent) {
      setNote(undefined);
      setStatus(
        format === "docx" ? "批注已保存到编辑草稿" : "选区批注已保存到编辑草稿",
      );
      return;
    }
    if (
      pathKey(conversation.projects.workspace.getState().activePath ?? "") !==
      pathKey(project)
    )
      throw new Error("请回到文件所属项目后再加入会话草稿");
    const instance = editor.current;
    const target = selectedTarget.current;
    if (selectedVersion.current !== generation.current)
      throw new Error("选区已变化，请重新写批注");
    if (!target) throw new Error("请先选择可编辑内容");
    const request = prepareOfficeEdit(target, () => generation.current);
    const session = conversation.conversation.foreground.session;
    const origin = session.getState();
    const prompt = [request.instruction, "修改要求：" + annotation.note].join(
      "\n",
    );
    if (!conversation.drafts.composer.prefill(prompt, [], { ifEmpty: true }))
      throw new Error("请先清空会话输入框");
    stopAgent.current?.();
    stopAgent.current = session.subscribe((state) => {
      if (
        state.agentKey !== origin.agentKey ||
        (origin.activeSessionId &&
          state.activeSessionId !== origin.activeSessionId)
      ) {
        stopAgent.current?.();
        return;
      }
      const item = state.items.at(-1);
      if (item?.kind !== "assistant" || item.isStreaming) return;
      try {
        const received = request.receive(item.text);
        if (received === false) return;
        const finish = async () => {
          await instance.flush();
          if (editor.current === instance) {
            document.update(instance.snapshot());
            setStatus("Agent 已修改当前草稿，可撤销或保存");
          }
        };
        if (received === true)
          void finish().catch((error: unknown) => setStatus(message(error)));
        else
          void received
            .then(finish)
            .catch((error: unknown) => setStatus(message(error)));
      } catch (error) {
        setStatus(message(error));
      }
      stopAgent.current?.();
    });
    setNote(undefined);
    setStatus("批注已加入当前会话草稿");
  }

  const isReadOnly = !document || document.isReadOnly || ready?.previewOnly;
  const disabled = !isReady || isBusy;
  return (
    <section
      className="office-panel flex h-full min-h-0 min-w-0 flex-col bg-base"
      aria-label="Office 文档编辑器"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div
          className="min-w-0 truncate text-ui-sm font-medium"
          data-hint={path}
        >
          {pathName(path)}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {!isReadOnly && (
            <>
              {format !== "pdf" && !document?.copyOnly && (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={disabled}
                  onClick={() => void run(() => save(false))}
                >
                  保存
                </ActionButton>
              )}
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={
                  isBusy ||
                  (!isReady &&
                    !(document?.isDirty && status.includes("旧编辑格式")))
                }
                onClick={() => void run(() => save(true))}
              >
                另存{format === "pdf" ? " PDF" : ""}
              </ActionButton>
              {
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={disabled}
                  onClick={() => {
                    selectedTarget.current = editor.current?.target?.();
                    selectedVersion.current = generation.current;
                    setNote({
                      quote: editor.current?.quote() ?? "",
                      text: document?.draft.note ?? "",
                    });
                  }}
                >
                  写批注
                </ActionButton>
              }
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={disabled}
                onClick={() =>
                  void run(async () => {
                    if (await editor.current?.undo()) setStatus("已撤销");
                  })
                }
              >
                撤销
              </ActionButton>
            </>
          )}
          {document?.isReadOnly && (
            <span className="text-ui-sm text-muted">只读预览</span>
          )}
        </div>
      </header>
      {document?.copyOnly && (
        <p className="shrink-0 px-3 py-2 text-ui-sm text-muted">
          {document.copyOnly}
        </p>
      )}
      {note && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-line px-3 py-2">
          {note.quote && (
            <blockquote className="max-h-16 overflow-auto border-l border-line pl-2 text-ui-sm text-muted">
              {note.quote}
            </blockquote>
          )}
          <textarea
            className={`${fieldSurfaceClass} min-h-16 resize-y`}
            aria-label="批注意见"
            value={note.text}
            onChange={(event) => setNote({ ...note, text: event.target.value })}
          />
          <div className="flex flex-wrap gap-1">
            <ActionButton
              tone="secondary"
              size="compact"
              disabled={disabled || !note.text.trim()}
              onClick={() => void run(() => saveNote(false))}
            >
              保存批注
            </ActionButton>
            <ActionButton
              tone="secondary"
              size="compact"
              disabled={disabled || !note.text.trim()}
              onClick={() => void run(() => saveNote(true))}
            >
              加入会话草稿
            </ActionButton>
            <ActionButton
              tone="secondary"
              size="compact"
              disabled={isBusy}
              onClick={() => setNote(undefined)}
            >
              取消
            </ActionButton>
          </div>
        </div>
      )}
      {status && (
        <p
          role="status"
          className="shrink-0 border-b border-line px-3 py-2 text-ui-sm text-muted"
        >
          {status}
          {openFailed && (
            <ActionButton
              tone="secondary"
              size="compact"
              onClick={() => setEditorVersion((v) => v + 1)}
            >
              重试打开
            </ActionButton>
          )}
        </p>
      )}
      {!isReady && !status && (
        <p role="status" className="shrink-0 px-3 py-2 text-ui-sm text-muted">
          正在打开文档…
        </p>
      )}
      {document?.isDirty &&
        (status === "已恢复本机编辑草稿" ||
          (!isReady && status.includes("旧编辑格式"))) && (
          <div className="shrink-0 border-b border-line px-3 py-1">
            <ActionButton
              tone="secondary"
              size="compact"
              disabled={isBusy}
              onClick={() =>
                void run(async () => {
                  await document.discard();
                  setEditorVersion((version) => version + 1);
                  setStatus("已恢复文件内容");
                })
              }
            >
              使用文件内容
            </ActionButton>
          </div>
        )}
      <div
        ref={container}
        data-product={format}
        className="office-editor relative min-h-0 min-w-0 flex-1 overflow-hidden"
      />
    </section>
  );
}
