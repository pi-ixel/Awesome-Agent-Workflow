export type OfficeFormat = "docx" | "xlsx" | "pptx" | "pdf";
export type OfficeSnapshot = Record<string, unknown>;

export interface OfficeFile {
  readonly revision: string;
  readonly snapshot: OfficeSnapshot;
  readonly copyOnly?: string;
}

export type OfficeExportResult =
  | { readonly kind: "saved"; readonly revision: string }
  | { readonly kind: "conflict" | "license" | "unsupported" };

export interface OfficeHost {
  read(path: string): Promise<OfficeFile>;
  save(
    source: string,
    destination: string,
    expected: string | null,
    snapshot: OfficeSnapshot,
    baseline: OfficeFile,
  ): Promise<OfficeExportResult>;
  readDraft(key: string): Promise<string | null>;
  writeDraft(key: string, data: string): Promise<void>;
  discardDraft(key: string): Promise<void>;
}
