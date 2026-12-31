import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { IndentOptions } from "./editor/indentation.ts";

import type { DocumentAnnotation } from "../../shared/annotations/types.ts";
export type { DocumentAnnotation } from "../../shared/annotations/types.ts";

export interface MarkdownDocument {
  readonly path: string;
  readonly base: string;
  readonly text: string;
  readonly conflict: boolean;
  readonly saving: boolean;
  readonly error: string | null;
}

export interface SaveReceipt {
  readonly docId: string;
  readonly operationId: string;
  readonly bufferVersion: number;
  readonly status: "saved" | "conflict" | "failed" | "unknown";
}
export interface DocumentSnapshot extends MarkdownDocument {
  readonly recovered?: boolean;
  readonly recoveryError?: string;
  readonly externalBase?: string;
  readonly pendingSave?: {
    readonly operationId: string;
    readonly bufferVersion: number;
    readonly contents: string;
  };
  readonly receipt?: SaveReceipt;
  readonly docId: string;
  readonly bufferVersion: number;
  readonly savedVersion: number;
}

export interface DocumentEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface MarkdownSnapshot {
  readonly documents: Readonly<Record<string, DocumentSnapshot>>;
  readonly confirmation: boolean;
  readonly confirmationProject?: string;
  readonly confirmationPaths?: readonly string[];
  readonly promptError: string | null;
}

export interface DocumentEditor {
  indentOptions?(path: string): Promise<IndentOptions>;
  readonly state: ReadonlySnapshot<MarkdownSnapshot>;
  snapshot(path: string): DocumentSnapshot | undefined;
  subscribeDraft(
    listener: (path: string, doc: DocumentSnapshot | undefined) => void,
  ): () => void;
  applyEdits(
    expected: DocumentSnapshot,
    edits: readonly DocumentEdit[],
    origin: string,
  ): boolean;
  bindTransactions(
    path: string,
    apply: (edits: readonly DocumentEdit[], origin: string) => boolean,
  ): () => void;
  openFile(
    path: string,
    raw: string,
    workspace: string,
    current: () => boolean,
  ): Promise<void>;
  flushRecovery(path: string): Promise<void>;
  receive(path: string, raw: string): void;
  edit(path: string, text: string): void;
  discard(path: string): void;
  fail(path: string, message: string): void;
  retain(path: string, project?: string): () => void;
  save(path: string, force?: boolean): Promise<boolean>;
  unsaved(project?: string): readonly MarkdownDocument[];
  confirm(project?: string, paths?: readonly string[]): Promise<boolean>;
  guard(
    action: () => void,
    project?: string,
    paths?: readonly string[],
  ): boolean;
  settle(choice: "save" | "discard" | "cancel"): Promise<void>;
}

export interface AnnotationDestination {
  readonly annotation: DocumentAnnotation;
  /** Opaque identity supplied by the annotation owner. */
  readonly target: object;
  readonly draft: boolean;
}

export interface AnnotationRequest extends AnnotationDestination {
  readonly nonce: number;
  readonly ready: boolean;
}
