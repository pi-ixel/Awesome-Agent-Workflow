/** editor.v1 的视图端口。位置是零基 UTF-16，工作区版本和不透明游标只在宿主解释。 */
export interface EditorPosition {
  readonly line: number;
  readonly character: number;
}
export interface EditorRange {
  readonly start: EditorPosition;
  readonly end: EditorPosition;
}
export interface EditorLocation {
  readonly path: string;
  readonly range: EditorRange;
}
export interface EditorTextEdit {
  readonly range: EditorRange;
  readonly expected: string;
  readonly insert: string;
}
export type EditorAction =
  | { op: "completion"; position: EditorPosition; trigger?: string }
  | { op: "signatureHelp"; position: EditorPosition }
  | { op: "hover"; position: EditorPosition }
  | { op: "diagnostics"; scope: "file" | "project" }
  | {
      op: "format";
      selection?: EditorRange;
      newline: "\n" | "\r\n";
      style: "default";
    }
  | { op: "codeActions"; diagnosticId: string; range: EditorRange };
export type EditorOperation = EditorAction["op"];
export interface CompletionEntry {
  readonly op: "completion";
  readonly id: string;
  readonly label: string;
  readonly qualifiedName: string;
  readonly kind: string;
  readonly typeName?: string | null;
  readonly sortKey: string;
  readonly replace: EditorTextEdit;
  readonly imports: readonly EditorTextEdit[];
}
export interface SignatureEntry {
  readonly op: "signatureHelp";
  readonly signatures: readonly string[];
  readonly activeSignature: number;
  readonly activeParameter?: number | null;
}
export interface HoverEntry {
  readonly op: "hover";
  readonly declaration: EditorRange;
  readonly signature: string;
  readonly summary: string;
  readonly source: EditorLocation;
}
export interface DiagnosticEntry {
  readonly op: "diagnostics";
  readonly id: string;
  readonly location: EditorLocation;
  readonly severity: "error" | "warning" | "information" | "hint";
  readonly rule: string;
  readonly message: string;
  readonly related: readonly EditorLocation[];
  readonly fixIds: readonly string[];
}
export interface CodeActionEntry {
  readonly op: "codeActions";
  readonly id: string;
  readonly title: string;
  readonly edits: readonly EditorTextEdit[];
}
export interface FormatEntry {
  readonly op: "format";
  readonly id: string;
  readonly edits: readonly EditorTextEdit[];
}
export type EditorEntry =
  | FormatEntry
  | CompletionEntry
  | SignatureEntry
  | HoverEntry
  | DiagnosticEntry
  | CodeActionEntry;
export interface EditorRequest {
  readonly requestId: string;
  readonly path: string;
  readonly docId: string;
  readonly bufferVersion: number;
  readonly text: string;
  readonly action: EditorAction;
  readonly cursor?: string;
}
export interface EditorPage {
  readonly requestId: string;
  readonly docId: string;
  readonly bufferVersion: number;
  readonly items: readonly EditorEntry[];
  readonly complete: boolean;
  readonly reason?: string | null;
  readonly nextCursor?: string | null;
  confirmTarget?(path: string): Promise<boolean>;
  /** 跨页面、跨授权期、跨工作区快照的结果不得再使用。 */
  current?(this: void): boolean;
}
export interface EditorIntelligence {
  readonly operations: readonly EditorOperation[];
  current(): boolean;
  /** 其他文件或工作区快照变化。当前文档输入由编辑器自身处理。 */
  subscribeInvalidation?(listener: () => void): () => void;
  query(request: EditorRequest, signal: AbortSignal): Promise<EditorPage>;
}
