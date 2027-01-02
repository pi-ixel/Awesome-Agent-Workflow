import { useStore } from "zustand";
import type { WrappedStore } from "../model/store.ts";
import { WrappedModal } from "./WrappedModal.tsx";

export function createWrappedOverlay(options: {
  readonly store: WrappedStore;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onSavePng?: (
    defaultFileName: string,
    dataUrl: string,
  ) => Promise<boolean>;
}) {
  return function WrappedOverlay() {
    const state = useStore(options.store);
    if (!state.isOpen) return null;
    return (
      <WrappedModal
        year={state.year}
        isLoading={state.isLoading}
        error={state.error}
        report={state.report}
        onClose={options.onClose}
        onRetry={options.onRetry}
        onSavePng={options.onSavePng}
      />
    );
  };
}
