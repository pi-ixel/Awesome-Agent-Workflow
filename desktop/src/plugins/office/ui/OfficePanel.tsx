import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  OfficeFile,
  OfficeFormat,
} from "../../../contracts/office/types.ts";
import { pathKey, pathName } from "../../../shared/panelPaths.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import type { HostDialogs } from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { WorkbenchAppearance } from "../../workbench/types.ts";
import type { OfficeEditor, OfficeEditorOptions } from "../editors/editor.ts";
import type { OfficeDocument, OfficeService } from "../service.ts";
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
  const busy = useRef(false);
  const [document, setDocument] = useState<OfficeDocument>();
  const [review, setReview] = useState<OfficeFile>();
  const [editorVersion, setEditorVersion] = useState(0);
  const [ready, setReady] = useState<{
    version: number;
    review?: OfficeFile;
  }>();
  const isReady = ready?.version === editorVersion && ready.review === review;
  const [isBusy, setIsBusy] = useState(false);
  const [status, setStatus] = useState("");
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
    let changed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let mounted: OfficeEditor | undefined;
    const viewport = host.ownerDocument.createElement("div");
    viewport.className = "office-editor-viewport";
    host.append(viewport);

    function capture() {
      clearTimeout(timer);
      if (!changed || !document || !mounted) return;
      changed = false;
      document.update(mounted.snapshot());
    }

    const unregister = document.registerCapture(async () => {
      if (!mounted || review) return;
      await mounted.flush();
      capture();
    });
    void editors[format]()
      .then(async ({ openEditor }) => {
        await document.waitForEditor();
        if (!active) return;
        const instance = await openEditor({
          container: viewport,
          snapshot: review?.snapshot ?? document.draft.snapshot,
          isReadOnly: document.isReadOnly || Boolean(review),
          isDark: appearance.getSnapshot().theme === "dark",
          onChange() {
            if (!active && !mounted) return;
            changed = true;
            clearTimeout(timer);
            timer = setTimeout(capture, 250);
          },
        });
        if (!active) {
          instance.dispose();
          return;
        }
        mounted = instance;
        editor.current = instance;
        setReady({ version: editorVersion, review });
      })
      .catch((error: unknown) => {
        if (active) setStatus(message(error));
      });

    return () => {
      active = false;
      unregister();
      capture();
      if (editor.current === mounted) editor.current = null;
      if (!mounted) {
        viewport.remove();
        return;
      }
      const previous = mounted;
      document.closeEditor(async () => {
        try {
          if (!review) await previous.flush();
          capture();
        } finally {
          previous.dispose();
          mounted = undefined;
          viewport.remove();
          await document.flush();
        }
      });
    };
  }, [appearance, document, editorVersion, format, review]);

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
            ? "Univer 无法把这项标注或编辑写入 PDF，草稿已保留。"
            : "Univer 无法保留这项编辑，草稿已保留。",
        );
        break;
      case "license":
        setStatus("Univer 导出授权或无水印额度不可用，草稿已保留。");
        break;
    }
  }

  async function saveNote(sendToAgent: boolean) {
    if (!document || !editor.current || !note || !note.text.trim()) return;
    const annotation = { note: note.text.trim(), quote: note.quote };
    if (!sendToAgent && format === "docx")
      await editor.current.annotate?.(annotation.note);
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
    let reviewPath = document.draft.reviewPath;
    if (!reviewPath) {
      reviewPath = path.replace(
        /[^/\\]+$/,
        `.aaw-office-review-${crypto.randomUUID()}.${format}`,
      );
      const result = await document.save(reviewPath, false, true);
      if (result.kind !== "saved")
        throw new Error("无法创建 Agent 编辑副本，当前草稿已保留");
      document.update(document.draft.snapshot, { reviewPath });
      await document.flush();
    }
    const prompt = [
      `请根据批注修改 Office 副本：${reviewPath}`,
      `原文件：${path}`,
      annotation.quote ? `选区：${annotation.quote}` : "",
      `批注：${annotation.note}`,
      "只修改副本，完成后报告改动，原文件由我检查后保存。",
    ]
      .filter(Boolean)
      .join("\n");
    if (!conversation.drafts.composer.prefill(prompt, [], { ifEmpty: true }))
      throw new Error("请打开会话并清空输入框后重试，批注和副本已保留");
    setNote(undefined);
    setStatus("批注已加入当前会话草稿");
  }

  async function applyReview() {
    if (!document || !review) return;
    document.update(review.snapshot, { reviewPath: undefined });
    await document.flush();
    setReview(undefined);
    setStatus("Agent 副本已应用到编辑草稿，点保存后写入原文件");
  }

  const isReadOnly = document?.isReadOnly ?? true;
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
          {!isReadOnly && !review && (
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
                disabled={disabled}
                onClick={() => void run(() => save(true))}
              >
                另存{format === "pdf" ? " PDF" : ""}
              </ActionButton>
              {format !== "pdf" && (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={disabled}
                  onClick={() =>
                    setNote({
                      quote: editor.current?.quote() ?? "",
                      text: document?.draft.note ?? "",
                    })
                  }
                >
                  写批注
                </ActionButton>
              )}
              {document?.draft.reviewPath && (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={disabled}
                  onClick={() =>
                    void run(async () => {
                      const reviewPath = document.draft.reviewPath;
                      if (!reviewPath) return;
                      await document.finish();
                      setReview(await office.review(reviewPath));
                      setStatus("正在预览 Agent 修改后的副本");
                    })
                  }
                >
                  查看 Agent 副本
                </ActionButton>
              )}
            </>
          )}
          {review && (
            <>
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={disabled}
                onClick={() => {
                  setReview(undefined);
                  setStatus("已回到当前编辑草稿");
                }}
              >
                查看修改前
              </ActionButton>
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={disabled}
                onClick={() => void run(applyReview)}
              >
                应用到草稿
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
        </p>
      )}
      {!isReady && !status && (
        <p role="status" className="shrink-0 px-3 py-2 text-ui-sm text-muted">
          正在打开文档…
        </p>
      )}
      {document?.isDirty && !review && status === "已恢复本机编辑草稿" && (
        <div className="shrink-0 border-b border-line px-3 py-1">
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={disabled}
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
