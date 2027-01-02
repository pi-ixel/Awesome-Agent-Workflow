import { createStore } from "zustand/vanilla";
import type { WrappedReport } from "../types.ts";

export interface WrappedStoreState {
  readonly isOpen: boolean;
  readonly isLoading: boolean;
  readonly year: number;
  readonly report: WrappedReport | null;
  readonly error: string;
  readonly seenYear: number | null;
}

export function createWrappedStore(initialYear: number, seenYear: number | null) {
  return createStore<WrappedStoreState>(() => ({
    isOpen: false,
    isLoading: false,
    year: initialYear,
    report: null,
    error: "",
    seenYear,
  }));
}

export type WrappedStore = ReturnType<typeof createWrappedStore>;
