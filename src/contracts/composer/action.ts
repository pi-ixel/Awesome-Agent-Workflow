import type { ComponentType } from "react";
export type ComposerPreview = { before: string; temporary: string; after: string };
export type Field = {
  input: HTMLTextAreaElement | null;
  draft: string;
  text: string;
  disabled: boolean;
  preview?: (value: ComposerPreview | null) => void;
  checkpoint?: (value: string) => void;
  background?: (value: string, expected: string) => void;
  commit: (value: string, caret: number) => void;
  lock: (active: boolean) => void;
  project?: string;
};
export let ComposerAction: ComponentType<{ field: Field }> | undefined;
export function registerComposerAction(action: typeof ComposerAction) {
  ComposerAction = action;
  return () => {
    if (ComposerAction === action) ComposerAction = undefined;
  };
}
