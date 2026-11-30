import type { OfficeEditTarget } from "../model/agentEdit.ts";
import type { OfficeSnapshot } from "../../../contracts/office/types.ts";

export interface OfficeEditor {
  readonly previewOnly?: boolean;
  target?(): OfficeEditTarget | undefined;
  undo(): Promise<boolean>;
  snapshot(): OfficeSnapshot;
  flush(): Promise<void>;
  quote(): string;
  annotate?(text: string): Promise<void>;
  setDarkMode(isDark: boolean): void;
  dispose(): void;
}

export interface OfficeEditorOptions {
  readonly title?: string;
  readonly container: HTMLElement;
  readonly signal?: AbortSignal;
  readonly snapshot: OfficeSnapshot;
  readonly isReadOnly: boolean;
  readonly isDark: boolean;
  readonly onChange: () => void;
}
