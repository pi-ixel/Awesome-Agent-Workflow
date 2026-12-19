import type { FeedbackMessage } from "../../../shared/ui/feedback.ts";

type ToastVariant = NonNullable<FeedbackMessage["variant"]>;

interface ToastOptions {
  readonly details?: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}
export interface ToastInput extends FeedbackMessage, ToastOptions {
  /** Zero keeps the toast visible until dismissed. */
  readonly durationMs?: number;
}

export interface ToastItem extends ToastOptions {
  readonly id: number;
  readonly message: string;
  readonly variant: ToastVariant;
  readonly durationMs: number;
  readonly dedupeKey: string | null;
}

export interface ToastSnapshot {
  readonly items: readonly ToastItem[];
}
