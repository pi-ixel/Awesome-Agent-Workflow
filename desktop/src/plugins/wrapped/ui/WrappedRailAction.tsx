import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { keyboardFocusClass } from "../../../shared/ui/controls.tsx";
import { GiftIcon } from "../../../shared/ui/icons.tsx";
import { defaultWrappedYear, isWrappedSeason } from "../model/report.ts";
import type { WrappedStore } from "../model/store.ts";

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
              className="pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-pill bg-danger-solid ring-1 ring-sidebar"
            />
          )}
        </span>
      </IconButton>
    );
  };
}
