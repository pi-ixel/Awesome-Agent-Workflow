import type {} from "cordis";
import type {
  OfficeFile,
  OfficeHost,
  OfficeSnapshot,
} from "../../contracts/office/types.ts";
import { isRemoteProjectPath, pathKey } from "../../shared/panelPaths.ts";
import { officeFormat } from "./model/document.ts";

export interface OfficeDraft extends OfficeFile {
  readonly editorBaseline?: OfficeSnapshot;
  readonly note?: string;
  readonly quote?: string;
}

function parseDraft(raw: string | null): OfficeDraft | undefined {
  if (!raw) return;
  const draft = JSON.parse(raw) as Partial<OfficeDraft>;
  if (
    !draft ||
    typeof draft.revision !== "string" ||
    !draft.snapshot ||
    typeof draft.snapshot !== "object" ||
    Array.isArray(draft.snapshot)
  ) {
    throw new Error("Office 草稿数据无法读取");
  }
  return {
    revision: draft.revision,
    snapshot: draft.snapshot,
    editorBaseline: draft.editorBaseline,
    note: draft.note,
    quote: draft.quote,
  };
}

export class OfficeDocument {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> = Promise.resolve();
  private closePending?: () => Promise<void>;
  private editorClosing?: Promise<void>;
  private hasPendingWrite = false;
  private current: OfficeDraft;
  private baseline: OfficeFile;
  private capture?: () => Promise<void>;
  isDirty: boolean;
  readonly isReadOnly: boolean;

  constructor(
    readonly path: string,
    private readonly key: string,
    private readonly host: OfficeHost,
    file: OfficeFile,
    draft?: OfficeDraft,
  ) {
    this.current = draft ?? file;
    this.baseline = file;
    this.isDirty = Boolean(draft);
    this.isReadOnly = isRemoteProjectPath(path);
  }

  get draft(): OfficeDraft {
    return this.current;
  }

  get copyOnly(): string | undefined {
    return this.baseline.copyOnly;
  }

  initializeEditor(snapshot: OfficeSnapshot): void {
    if (!this.isDirty)
      this.current = {
        ...this.current,
        snapshot,
        editorBaseline: structuredClone(snapshot),
      };
  }

  registerCapture(capture: () => Promise<void>): () => void {
    this.capture = capture;
    return () => {
      if (this.capture === capture) this.capture = undefined;
    };
  }

  async finish(): Promise<void> {
    await this.waitForEditor();
    await this.capture?.();
    await this.flush();
  }

  closeEditor(close: () => Promise<void>): void {
    this.closePending = close;
    void this.waitForEditor().catch(() => {});
  }

  async waitForEditor(): Promise<void> {
    const close = this.closePending;
    if (!close) return;
    this.editorClosing ??= Promise.resolve()
      .then(close)
      .then(() => {
        this.closePending = undefined;
      })
      .finally(() => {
        this.editorClosing = undefined;
      });
    await this.editorClosing;
  }

  update(
    snapshot: OfficeSnapshot,
    changes?: Pick<OfficeDraft, "note" | "quote">,
  ): void {
    if (this.isReadOnly) return;
    this.current = { ...this.current, ...changes, snapshot };
    this.isDirty = true;
    this.hasPendingWrite = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush().catch(() => {});
    }, 400);
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.hasPendingWrite) return await this.pending;
    this.hasPendingWrite = false;
    const draft = this.current;
    const previous = this.pending;
    this.pending = previous
      .catch(() => {})
      .then(() => this.host.writeDraft(this.key, JSON.stringify(draft)));
    try {
      await this.pending;
    } catch (error) {
      this.hasPendingWrite = true;
      throw error;
    }
  }

  async save(destination: string, allowReplaceOriginal: boolean) {
    if (this.isReadOnly) throw new Error("远程 Office 文件仅供预览");
    const original = pathKey(destination) === pathKey(this.path);
    if (
      original &&
      (!allowReplaceOriginal ||
        officeFormat(this.path) === "pdf" ||
        this.copyOnly)
    )
      throw new Error("请选择其他文件名另存");
    await this.flush();
    const captured = this.current;
    const result = await this.host.save(
      this.path,
      destination,
      original ? captured.revision : null,
      captured.snapshot,
      {
        revision: captured.revision,
        snapshot: captured.editorBaseline ?? this.baseline.snapshot,
      },
    );
    if (result.kind !== "saved") return result;
    // 导出期间的输入仍然属于当前草稿。
    if (original) {
      this.current = {
        ...this.current,
        editorBaseline: captured.snapshot,
        revision: result.revision,
      };
      this.baseline = {
        revision: result.revision,
        snapshot: captured.snapshot,
      };
    }
    if (
      original &&
      this.current.snapshot === captured.snapshot &&
      this.current.note === captured.note
    ) {
      this.pending = this.pending
        .catch(() => {})
        .then(() => this.host.discardDraft(this.key));
      try {
        await this.pending;
        if (
          this.current.snapshot === captured.snapshot &&
          !this.hasPendingWrite
        )
          this.isDirty = false;
      } catch (error) {
        this.hasPendingWrite = true;
        throw error;
      }
    } else if (original && this.isDirty) {
      this.hasPendingWrite = true;
      await this.flush();
    }
    return result;
  }

  async discard(): Promise<void> {
    clearTimeout(this.timer);
    this.hasPendingWrite = false;
    this.pending = this.pending
      .catch(() => {})
      .then(() => this.host.discardDraft(this.key));
    await this.pending;
    this.current = this.baseline;
    this.isDirty = false;
  }
}

export function createOfficeService(host: OfficeHost | undefined) {
  const files = new Map<string, Promise<OfficeDocument>>();
  return {
    open(path: string): Promise<OfficeDocument> {
      if (!host)
        return Promise.reject(
          new Error("请在 Desktop 客户端中打开 Office 文件"),
        );
      const key = pathKey(path);
      const existing = files.get(key);
      if (existing) return existing;
      const request = (async () => {
        const draft = isRemoteProjectPath(path)
          ? undefined
          : parseDraft(await host.readDraft(key));
        try {
          const file = await host.read(path);
          return new OfficeDocument(path, key, host, file, draft);
        } catch (error) {
          if (!draft) throw error;
          return new OfficeDocument(path, key, host, draft, draft);
        }
      })().catch((error: unknown) => {
        files.delete(key);
        throw error;
      });
      files.set(key, request);
      return request;
    },
    async flush() {
      const opened = await Promise.allSettled(files.values());
      await Promise.all(
        opened.flatMap((result) =>
          result.status === "fulfilled" ? [result.value.finish()] : [],
        ),
      );
    },
  };
}

export type OfficeService = ReturnType<typeof createOfficeService>;

declare module "cordis" {
  interface Context {
    office: OfficeService;
  }
}
