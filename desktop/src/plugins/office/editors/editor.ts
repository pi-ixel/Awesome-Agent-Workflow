import type { OfficeEditTarget } from "../model/agentEdit.ts";
import { CommandType, LifecycleStages, type Univer } from "@univerjs/core";
import type { FUniver } from "@univerjs/core/facade";
import type { OfficeSnapshot } from "../../../contracts/office/types.ts";

export const clientLicense =
  typeof import.meta.env.VITE_UNIVER_LICENSE === "string"
    ? import.meta.env.VITE_UNIVER_LICENSE
    : "";

export interface OfficeEditor {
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
  readonly container: HTMLElement;
  readonly signal?: AbortSignal;
  readonly snapshot: OfficeSnapshot;
  readonly isReadOnly: boolean;
  readonly isDark: boolean;
  readonly onChange: () => void;
}

export function editorHandle(
  univer: Univer,
  api: FUniver,
  options: OfficeEditorOptions,
  product: Omit<OfficeEditor, "dispose" | "setDarkMode" | "flush" | "undo"> & {
    flush?: OfficeEditor["flush"];
    fitWidth?: (width: number) => boolean;
  },
): OfficeEditor {
  api.toggleDarkMode(options.isDark);
  const change = api.addEvent(api.Event.CommandExecuted, ({ type }) => {
    if (!options.isReadOnly && type === CommandType.MUTATION)
      options.onChange();
  });
  let lastWidth = 0;
  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fit);
  });
  function fit() {
    const width = options.container.clientWidth;
    if (width > 0 && width !== lastWidth && product.fitWidth?.(width))
      lastWidth = width;
  }
  const lifecycle = api.addEvent(api.Event.LifeCycleChanged, ({ stage }) => {
    if (stage >= LifecycleStages.Rendered) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    }
  });
  if (product.fitWidth) observer.observe(options.container);
  return {
    target: product.target,
    undo: () => api.undo(),
    snapshot: product.snapshot,
    quote: product.quote,
    annotate: product.annotate,
    flush: product.flush ?? (() => Promise.resolve()),
    setDarkMode: (isDark) => api.toggleDarkMode(isDark),
    dispose() {
      observer.disconnect();
      cancelAnimationFrame(frame);
      lifecycle.dispose();
      change.dispose();
      univer.dispose();
    },
  };
}
