import { useEffect, useMemo, useRef, useState } from "react";
import { describeUnknownError } from "../../../../shared/errors.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import type {
  FileSearchMatch,
  FileSearchSession,
} from "../../../host/types.ts";
import type { DocumentsService } from "../../service.ts";

type FileSearchEntry = FileSearchMatch & { key: string };

const CHECK_INTERVAL_MS = 20;

interface SearchState {
  entries: readonly FileSearchEntry[];
  loading: boolean;
  error: string | null;
  notice: string | null;
  loadMore?: () => void;
}

const EMPTY: SearchState = {
  entries: [],
  loading: false,
  error: null,
  notice: null,
};
const WAITING: SearchState = { ...EMPTY, loading: true };

export function useFileSearch({
  open,
  root,
  query,
  refreshVersion,
}: {
  open: NonNullable<DocumentsService["openFileSearch"]>;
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
    if (!scope.active) return;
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
    let target = 256;
    let lastYield = performance.now();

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
              key: pathKey(entry.path),
            })),
          );
        }
        // 首屏边扫边显示，够一页后停在当前游标，靠近列表末端才继续。
        const pause = !page.done && entries.length >= target;
        let resumed = false;
        const loadMore = () => {
          if (cancelled || resumed) return;
          resumed = true;
          setState({
            scope,
            query,
            entries,
            loading: true,
            error: null,
            notice: page.notice,
          });
          target = entries.length + 256;
          void read(search);
        };
        if (page.entries.length || page.done || page.notice) {
          setState({
            scope,
            query,
            entries,
            loading: !page.done && !pause,
            error: null,
            notice: page.notice,
            loadMore: pause ? loadMore : undefined,
          });
        }
        if (page.done || pause) return;
        if (page.more && performance.now() - lastYield < 8) void read(search);
        else
          timer = setTimeout(
            () => {
              lastYield = performance.now();
              void read(search);
            },
            page.more ? 0 : cursor === 0 ? 5 : CHECK_INTERVAL_MS,
          );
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

  if (!query) return EMPTY;
  return state?.scope === scope && state.query === query ? state : WAITING;
}
