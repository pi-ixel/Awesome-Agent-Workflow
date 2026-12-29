import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { keyboardFocusClass } from "../../../shared/ui/controls.tsx";
import { defaultWrappedYear, isWrappedSeason } from "../model/report.ts";
import type { WrappedStore } from "../model/store.ts";

function GiftIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13" />
      <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
    </svg>
  );
}

export function createWrappedRailAction(options: {
  readonly store: WrappedStore;
  readonly onOpen: () => void;
}) {
  return function WrappedRailAction() {
    const isOpen = useStore(options.store, (state) => state.isOpen);
    const seenYear = useStore(options.store, (state) => state.seenYear);
    if (!isWrappedSeason()) return null;
    const targetYear = defaultWrappedYear();
    const hasUnread = seenYear !== targetYear;

    return (
      <IconButton
        iconSize="rail"
        type="button"
        aria-label={`${targetYear} 年度回顾`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        data-active={isOpen}
        data-testid="wrapped-rail-button"
        data-hint={`${targetYear} 年度回顾`}
        className={`relative grid shrink-0 place-items-center rounded-control text-ink-mute transition-colors hover:bg-hover hover:text-ink data-[active=true]:bg-hover data-[active=true]:text-ink ${keyboardFocusClass}`}
        onClick={options.onOpen}
      >
        <span className="relative inline-flex">
          <GiftIcon className="ui-icon-18" />
          {hasUnread && (
            <span
              aria-label="未读年度回顾"
              className="pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-full bg-danger-solid ring-1 ring-sidebar"
            />
          )}
        </span>
      </IconButton>
    );
  };
}
