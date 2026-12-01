import { useEffect, useMemo, useRef, useState } from "react";
import { describeUnknownError } from "../../../../shared/errors.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import type { FileSearchSession } from "../../../host/types.ts";
import type { DocumentsService } from "../../service.ts";
import type { FileSearchEntry } from "./useFileSearchIndex.ts";

const CHECK_INTERVAL_MS = 20;

interface SearchState {
  entries: readonly FileSearchEntry[];
  loading: boolean;
  error: string | null;
  notice: string | null;
}

const EMPTY: SearchState = {
  entries: [],
  loading: false,
  error: null,
  notice: null,
};
const WAITING: SearchState = { ...EMPTY, loading: true };

export function useNativeFileSearch({
  open,
  root,
  query,
  refreshVersion,
}: {
  open: DocumentsService["openFileSearch"];
  root: string;
  query: string;
  refreshVersion: number;
}): SearchState {
  // 非空词之间切换不改变扫描身份。
  const active = !!query;
  const scope = useMemo(
    () => ({ open, root, active, refreshVersion }),
    [open, root, active, refreshVersion],
  );
  const session = useRef<Promise<FileSearchSession> | null>(null);
  const [state, setState] = useState<
    (SearchState & { scope: typeof scope; query: string }) | null
  >(null);
  if (state && (state.scope !== scope || state.query !== query)) setState(null);

  useEffect(() => {
    if (!scope.active || !scope.open) return;
    const open = scope.open;
    const pending = Promise.resolve().then(() => open(scope.root));
    session.current = pending;
    return () => {
      session.current = null;
      void pending.then((search) => search.close()).catch(() => {});
    };
  }, [scope]);

  useEffect(() => {
    const pending = session.current;
    if (!pending || !query) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let entries: FileSearchEntry[] = [];
    let cursor = 0;

    async function read(search: FileSearchSession) {
      if (cancelled) return;
      try {
        const page = await search.page(query, cursor);
        if (cancelled) return;
        cursor = page.next;
        if (page.entries.length) {
          entries = entries.concat(
            page.entries.map((entry) => ({
              ...entry,
              name: entry.relativePath,
              key: pathKey(entry.path),
            })),
          );
        }
        // 扫描还没有新匹配时，不重绘空列表。
        if (page.entries.length || page.done || page.notice) {
          setState({
            scope,
            query,
            entries,
            loading: !page.done,
            error: null,
            notice: page.notice,
          });
        }
        if (page.more) void read(search);
        else if (!page.done)
          timer = setTimeout(() => void read(search), CHECK_INTERVAL_MS);
      } catch (error) {
        fail(error);
      }
    }

    function fail(error: unknown) {
      if (!cancelled)
        setState({
          ...EMPTY,
          scope,
          query,
          error: describeUnknownError(error),
        });
    }

    void pending.then(read, fail);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [scope, query]);

  if (!open || !query) return EMPTY;
  return state?.scope === scope && state.query === query ? state : WAITING;
}
