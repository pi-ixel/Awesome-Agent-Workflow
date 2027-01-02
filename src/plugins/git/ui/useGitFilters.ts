import type { ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import { createContext, useContext, useState } from "react";

type Page = "branches" | "trees" | "remote" | "stash";
export type Pair = readonly [string, string];
export const empty: Pair = ["", ""];
export const ListContext = createContext<{
  host: HTMLDivElement | null;
  extra: readonly ContextMenuEntry[];
  setExtra: (entries: readonly ContextMenuEntry[]) => void;
  compact: boolean;
  attach: (node: HTMLDivElement | null) => void;
  filters: Record<Page, Pair>;
  change: (page: Page, value: Pair) => void;
} | null>(null);

export function useGitFilters(page: Page, inline = true) {
  const scope = useContext(ListContext);
  const [local, save] = useState<Pair>(empty);
  const filters = inline && scope ? scope.filters[page] : local;
  function change(index: number, value: string) {
    const next: Pair = index === 0 ? [value, filters[1]] : [filters[0], value];
    if (inline && scope) scope.change(page, next);
    else save(next);
  }
  const keys = filters.map((t) => t.trim().toLowerCase());
  return {
    filters,
    change,
    clear: () => (inline && scope ? scope.change(page, empty) : save(empty)),
    active: keys.some(Boolean),
    matches: (first: string, second: string) =>
      first.toLowerCase().includes(keys[0]!) &&
      second.toLowerCase().includes(keys[1]!),
  };
}
